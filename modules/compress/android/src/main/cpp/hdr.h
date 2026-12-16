// Decoder frames to encoder frames, shared by the encoder bridges, for the three cases scaler.h alone can't do:
// - HDR kept: 10-bit samples into a 10-bit encoder (x265 Main10).
// - HDR to SDR: PQ (HDR10) or HLG, BT.2020, tone-mapped to 8-bit BT.709 SDR.
// - 10-bit SDR into an 8-bit encoder.
// Decoders give 8-bit YUV_420_888 or 10-bit P010 (16-bit samples, the value in the top 10 bits); [bytes] says
// which. Chroma may be planar or interleaved: pixel strides are in bytes.
#pragma once
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "scaler.h"

#define TRANSFER_PQ 16
#define TRANSFER_HLG 18
#define LUT_SIZE 4096
/** SDR reference white (BT.2408): HDR at 203 nits becomes SDR's 100%. */
#define SDR_WHITE_NITS 203.0f
/** Below this (of SDR white), levels pass unchanged; above, highlights roll off smoothly towards white. */
#define TONE_KNEE 0.75f

/** One sample, as 10 bits. */
static inline int sample10(const uint8_t *row, int x, int pixelStride, int bytes) {
  if (bytes == 2) {
    uint16_t v;
    memcpy(&v, row + (size_t)x * pixelStride, 2);
    return v >> 6;
  }
  return row[(size_t)x * pixelStride] << 2;
}

static inline float clamp01(float v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

typedef struct {
  int transfer;
  int fullRange;
  /** Non-linear R', G' or B' (LUT_SIZE steps over 0–1) to linear light: PQ in units of SDR white, HLG scene light 0–1. */
  float toLinear[LUT_SIZE];
  /** HLG only: the display gain for scene luminance Ys (LUT_SIZE steps over 0–1), in units of SDR white. */
  float hlgGain[LUT_SIZE];
  /** sqrt(L) (LUT_SIZE steps over 0–1) to BT.709 / BT.1886 non-linear V = L^(1/2.4); sqrt keeps the shadows fine. */
  float toGamma[LUT_SIZE];
} ToneMap;

static ToneMap *tonemap_new(int transfer, int fullRange) {
  ToneMap *t = calloc(1, sizeof(ToneMap));
  if (!t) return NULL;
  t->transfer = transfer;
  t->fullRange = fullRange;
  for (int i = 0; i < LUT_SIZE; i++) {
    double e = (double)i / (LUT_SIZE - 1);
    if (transfer == TRANSFER_PQ) {
      // SMPTE ST 2084 EOTF, in nits, then relative to SDR white.
      const double m1 = 0.1593017578125, m2 = 78.84375, c1 = 0.8359375, c2 = 18.8515625, c3 = 18.6875;
      double ep = pow(e, 1 / m2);
      double num = ep - c1 > 0 ? ep - c1 : 0;
      t->toLinear[i] = (float)(pow(num / (c2 - c3 * ep), 1 / m1) * 10000.0 / SDR_WHITE_NITS);
    } else {
      // BT.2100 HLG inverse OETF: scene light 0–1.
      const double a = 0.17883277, b = 0.28466892, c = 0.55991073;
      t->toLinear[i] = (float)(e <= 0.5 ? e * e / 3 : (exp((e - c) / a) + b) / 12);
      // HLG OOTF for a 1000-nit display: Fd = 1000 · Ys^(γ−1) · E, γ = 1.2.
      t->hlgGain[i] = (float)(1000.0 * pow(e, 0.2) / SDR_WHITE_NITS);
    }
    t->toGamma[i] = (float)pow(e * e, 1 / 2.4);
  }
  return t;
}

static inline float lut(const float *table, float x) { return table[(int)(clamp01(x) * (LUT_SIZE - 1) + 0.5f)]; }

/** Highlights above the knee roll off towards 1 (SDR white) with slope 1 at the knee: no visible seam. */
static inline float roll_off(float m) {
  if (m <= TONE_KNEE) return m;
  return TONE_KNEE + (1 - TONE_KNEE) * (1 - expf(-(m - TONE_KNEE) / (1 - TONE_KNEE)));
}

/** One HDR pixel (normalised Y', Cb, Cr, BT.2020) to BT.709 non-linear R'G'B' (0–1). */
static inline void tonemap_pixel(const ToneMap *t, float y, float cb, float cr, float out[3]) {
  // BT.2020 non-constant luminance Y'CbCr to R'G'B'.
  float r = lut(t->toLinear, y + 1.4746f * cr);
  float g = lut(t->toLinear, y - 0.16455f * cb - 0.57135f * cr);
  float b = lut(t->toLinear, y + 1.8814f * cb);
  if (t->transfer == TRANSFER_HLG) {
    float gain = lut(t->hlgGain, 0.2627f * r + 0.6780f * g + 0.0593f * b);
    r *= gain;
    g *= gain;
    b *= gain;
  }
  // Tone-map the brightest channel and scale the others with it, so hues stay put.
  float m = r > g ? (r > b ? r : b) : (g > b ? g : b);
  if (m > TONE_KNEE) {
    float s = roll_off(m) / m;
    r *= s;
    g *= s;
    b *= s;
  }
  // BT.2020 to BT.709 primaries; colours outside BT.709 are clipped.
  float r7 = 1.6605f * r - 0.5876f * g - 0.0728f * b;
  float g7 = -0.1246f * r + 1.1329f * g - 0.0083f * b;
  float b7 = -0.0182f * r - 0.1006f * g + 1.1187f * b;
  out[0] = lut(t->toGamma, sqrtf(clamp01(r7)));
  out[1] = lut(t->toGamma, sqrtf(clamp01(g7)));
  out[2] = lut(t->toGamma, sqrtf(clamp01(b7)));
}

static inline uint8_t to8(float v) {
  int i = (int)(v + 0.5f);
  return i < 0 ? 0 : i > 255 ? 255 : (uint8_t)i;
}

/** HDR frame (w, h even) to 8-bit BT.709 limited-range planar 4:2:0, chroma from the average of each 2×2 block. */
static void tonemap_frame(const ToneMap *t, const uint8_t *y, int yRowStride, int bytes, const uint8_t *u, const uint8_t *v,
                          int uvRowStride, int uvPixelStride, int w, int h, uint8_t *const dst[3], const int dstStride[3]) {
  const float yOff = t->fullRange ? 0 : 64, yScale = t->fullRange ? 1023 : 876, cScale = t->fullRange ? 1023 : 896;
  for (int j = 0; j < h; j += 2) {
    const uint8_t *urow = u + (size_t)(j / 2) * uvRowStride;
    const uint8_t *vrow = v + (size_t)(j / 2) * uvRowStride;
    uint8_t *crow = dst[1] + (size_t)(j / 2) * dstStride[1];
    uint8_t *drow = dst[2] + (size_t)(j / 2) * dstStride[2];
    for (int i = 0; i < w; i += 2) {
      float cb = (sample10(urow, i / 2, uvPixelStride, bytes) - 512) / cScale;
      float cr = (sample10(vrow, i / 2, uvPixelStride, bytes) - 512) / cScale;
      float sum[3] = {0, 0, 0};
      for (int dy = 0; dy < 2; dy++) {
        const uint8_t *row = y + (size_t)(j + dy) * yRowStride;
        uint8_t *out = dst[0] + (size_t)(j + dy) * dstStride[0];
        for (int dx = 0; dx < 2; dx++) {
          float rgb[3];
          tonemap_pixel(t, (sample10(row, i + dx, bytes, bytes) - yOff) / yScale, cb, cr, rgb);
          out[i + dx] = to8(16 + 219 * (0.2126f * rgb[0] + 0.7152f * rgb[1] + 0.0722f * rgb[2]));
          sum[0] += rgb[0];
          sum[1] += rgb[1];
          sum[2] += rgb[2];
        }
      }
      float r = sum[0] / 4, g = sum[1] / 4, b = sum[2] / 4;
      float ya = 0.2126f * r + 0.7152f * g + 0.0722f * b;
      crow[i / 2] = to8(128 + 224 * (b - ya) / 1.8556f);
      drow[i / 2] = to8(128 + 224 * (r - ya) / 1.5748f);
    }
  }
}

/** 10-bit (or 8-bit) frame to 8-bit planar, unchanged otherwise: for 10-bit SDR into an 8-bit encoder. */
static void narrow_frame(const uint8_t *y, int yRowStride, int bytes, const uint8_t *u, const uint8_t *v, int uvRowStride,
                         int uvPixelStride, int w, int h, uint8_t *const dst[3], const int dstStride[3]) {
  for (int j = 0; j < h; j++) {
    const uint8_t *row = y + (size_t)j * yRowStride;
    uint8_t *out = dst[0] + (size_t)j * dstStride[0];
    for (int i = 0; i < w; i++) {
      int s = (sample10(row, i, bytes, bytes) + 2) >> 2;
      out[i] = s > 255 ? 255 : (uint8_t)s;
    }
  }
  for (int j = 0; j < h / 2; j++) {
    const uint8_t *ur = u + (size_t)j * uvRowStride;
    const uint8_t *vr = v + (size_t)j * uvRowStride;
    uint8_t *uo = dst[1] + (size_t)j * dstStride[1];
    uint8_t *vo = dst[2] + (size_t)j * dstStride[2];
    for (int i = 0; i < w / 2; i++) {
      int a = (sample10(ur, i, uvPixelStride, bytes) + 2) >> 2, b = (sample10(vr, i, uvPixelStride, bytes) + 2) >> 2;
      uo[i] = a > 255 ? 255 : a;
      vo[i] = b > 255 ? 255 : b;
    }
  }
}

/**
 * Frame to 10-bit planar samples (uint16) at [dstW]×[dstH]. Sizes normally match; when the decoder's picture is a few
 * pixels off, edge pixels are repeated or the extra ones dropped.
 */
static inline void widen_frame(const uint8_t *y, int yRowStride, int bytes, const uint8_t *u, const uint8_t *v, int uvRowStride,
                        int uvPixelStride, int srcW, int srcH, uint16_t *const dst[3], const int dstStride[3], int dstW, int dstH) {
  for (int j = 0; j < dstH; j++) {
    const uint8_t *row = y + (size_t)(j < srcH ? j : srcH - 1) * yRowStride;
    uint16_t *out = dst[0] + (size_t)j * dstStride[0];
    for (int i = 0; i < dstW; i++) out[i] = (uint16_t)sample10(row, i < srcW ? i : srcW - 1, bytes, bytes);
  }
  int cw = srcW / 2, ch = srcH / 2;
  for (int j = 0; j < dstH / 2; j++) {
    const uint8_t *ur = u + (size_t)(j < ch ? j : ch - 1) * uvRowStride;
    const uint8_t *vr = v + (size_t)(j < ch ? j : ch - 1) * uvRowStride;
    uint16_t *uo = dst[1] + (size_t)j * dstStride[1];
    uint16_t *vo = dst[2] + (size_t)j * dstStride[2];
    for (int i = 0; i < dstW / 2; i++) {
      int x = i < cw ? i : cw - 1;
      uo[i] = (uint16_t)sample10(ur, x, uvPixelStride, bytes);
      vo[i] = (uint16_t)sample10(vr, x, uvPixelStride, bytes);
    }
  }
}

/**
 * Everything an 8-bit encoder needs from a decoder frame: tone-mapped (HDR), narrowed (10-bit SDR) or as it is,
 * then scaled to the output size.
 */
typedef struct {
  Scaler scaler;
  ToneMap *tm;
  uint8_t *tmp;
  int tmpW, tmpH;
} Input8;

static int input8_frame(Input8 *in, const uint8_t *y, int yRowStride, int bytes, const uint8_t *u, const uint8_t *v,
                        int uvRowStride, int uvPixelStride, int srcW, int srcH, uint8_t *const dst[3], const int dstStride[3]) {
  if (!in->tm && bytes == 1)
    return scale_frame(&in->scaler, y, yRowStride, u, v, uvRowStride, uvPixelStride, srcW, srcH, dst, dstStride);
  if (in->tmpW != srcW || in->tmpH != srcH) {
    free(in->tmp);
    in->tmp = malloc((size_t)srcW * srcH * 3 / 2);
    if (!in->tmp) return -1;
    in->tmpW = srcW;
    in->tmpH = srcH;
  }
  uint8_t *planes[3] = {in->tmp, in->tmp + (size_t)srcW * srcH, in->tmp + (size_t)srcW * srcH * 5 / 4};
  int strides[3] = {srcW, srcW / 2, srcW / 2};
  if (in->tm)
    tonemap_frame(in->tm, y, yRowStride, bytes, u, v, uvRowStride, uvPixelStride, srcW, srcH, planes, strides);
  else
    narrow_frame(y, yRowStride, bytes, u, v, uvRowStride, uvPixelStride, srcW, srcH, planes, strides);
  return scale_frame(&in->scaler, planes[0], srcW, planes[1], planes[2], srcW / 2, 1, srcW, srcH, dst, dstStride);
}

static void input8_free(Input8 *in) {
  scalers_free(&in->scaler);
  free(in->tm);
  free(in->tmp);
  in->tm = NULL;
  in->tmp = NULL;
}
