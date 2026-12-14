// Lanczos-3 scaler shared by the encoder bridges: HandBrake's scaling, from the decoder's YUV 4:2:0 planes
// (planar or semi-planar) to the output size.
#pragma once
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define FILTER_BITS 14
#define LANCZOS_A 3

/** One resampling direction: for each output pixel, the first source pixel and its weights. */
typedef struct {
  int dst;
  int taps;
  int *start;     // [dst]
  int16_t *coef;  // [dst * taps]
} Filter;


static double lanczos(double x) {
  if (x == 0) return 1.0;
  if (x <= -LANCZOS_A || x >= LANCZOS_A) return 0.0;
  double px = M_PI * x;
  return LANCZOS_A * sin(px) * sin(px / LANCZOS_A) / (px * px);
}

/** Lanczos-3 from [src] to [dst] pixels; when shrinking, the kernel widens so it also low-pass filters. */
static int filter_init(Filter *f, int src, int dst) {
  double scale = (double)src / dst;
  double support = LANCZOS_A * (scale > 1 ? scale : 1);
  double stretch = scale > 1 ? scale : 1;
  f->dst = dst;
  f->taps = (int)ceil(support) * 2 + 1;
  if (f->taps > src) f->taps = src;  // never read past a tiny source
  if (f->taps > 63) f->taps = 63;
  f->start = malloc(sizeof(int) * dst);
  f->coef = malloc(sizeof(int16_t) * dst * f->taps);
  double *w = malloc(sizeof(double) * f->taps);
  if (!f->start || !f->coef || !w) {
    free(w);
    return -1;
  }
  for (int i = 0; i < dst; i++) {
    double center = (i + 0.5) * scale - 0.5;
    int first = (int)floor(center - support) + 1;
    double sum = 0;
    for (int k = 0; k < f->taps; k++) {
      w[k] = lanczos((first + k - center) / stretch);
      sum += w[k];
    }
    // Edge pixels repeat, so weights that fall outside the source fold onto the first/last pixel.
    int start = first < 0 ? 0 : first;
    if (start > src - f->taps) start = src - f->taps > 0 ? src - f->taps : 0;
    int16_t *c = f->coef + (size_t)i * f->taps;
    double acc[64] = {0};
    int n = f->taps < 64 ? f->taps : 64;
    for (int k = 0; k < f->taps; k++) {
      int s = first + k;
      if (s < 0) s = 0;
      if (s > src - 1) s = src - 1;
      int slot = s - start;
      if (slot < 0) slot = 0;
      if (slot >= n) slot = n - 1;
      acc[slot] += w[k] / sum;
    }
    int total = 0;
    for (int k = 0; k < f->taps; k++) {
      c[k] = k < n ? (int16_t)lrint(acc[k] * (1 << FILTER_BITS)) : 0;
      total += c[k];
    }
    // Rounding can leave the weights a little off 1.0; put the remainder on the centre tap.
    int mid = (int)lrint(center) - start;
    if (mid < 0) mid = 0;
    if (mid >= f->taps) mid = f->taps - 1;
    c[mid] += (1 << FILTER_BITS) - total;
    f->start[i] = start;
  }
  free(w);
  return 0;
}

static void filter_free(Filter *f) {
  free(f->start);
  free(f->coef);
  f->start = NULL;
  f->coef = NULL;
}

static inline uint8_t clip8(int v) {
  v = (v + (1 << (FILTER_BITS - 1))) >> FILTER_BITS;
  return v < 0 ? 0 : v > 255 ? 255 : (uint8_t)v;
}

/** Scales one plane: [src] has [pixelStride] bytes between pixels (2 for interleaved chroma). */
static void scale_plane(const Filter *h, const Filter *v, uint8_t *tmp, const uint8_t *src, int srcH, int rowStride,
                        int pixelStride, uint8_t *dst, int dstStride) {
  int dstW = h->dst;
  for (int y = 0; y < srcH; y++) {
    const uint8_t *row = src + (size_t)y * rowStride;
    uint8_t *out = tmp + (size_t)y * dstW;
    for (int x = 0; x < dstW; x++) {
      const int16_t *c = h->coef + (size_t)x * h->taps;
      const uint8_t *p = row + (size_t)h->start[x] * pixelStride;
      int sum = 0;
      for (int k = 0; k < h->taps; k++) sum += c[k] * p[k * pixelStride];
      out[x] = clip8(sum);
    }
  }
  for (int y = 0; y < v->dst; y++) {
    const int16_t *c = v->coef + (size_t)y * v->taps;
    const uint8_t *base = tmp + (size_t)v->start[y] * dstW;
    uint8_t *out = dst + (size_t)y * dstStride;
    for (int x = 0; x < dstW; x++) {
      int sum = 0;
      for (int k = 0; k < v->taps; k++) sum += c[k] * base[(size_t)k * dstW + x];
      out[x] = clip8(sum);
    }
  }
}

/** Same size: copy (and de-interleave chroma when [pixelStride] is 2). */
static void copy_plane(const uint8_t *src, int w, int h, int rowStride, int pixelStride, uint8_t *dst, int dstStride) {
  for (int y = 0; y < h; y++) {
    const uint8_t *row = src + (size_t)y * rowStride;
    uint8_t *out = dst + (size_t)y * dstStride;
    if (pixelStride == 1) {
      memcpy(out, row, w);
    } else {
      for (int x = 0; x < w; x++) out[x] = row[(size_t)x * pixelStride];
    }
  }
}

/** Scales decoder frames (any size) to the output size, Y and both chroma planes. */
typedef struct {
  int width, height;  // output
  int srcW, srcH;     // built for this source size
  int identity;
  Filter hY, vY, hC, vC;
  uint8_t *tmp;  // horizontal pass output: srcH rows of width
} Scaler;

static void scalers_free(Scaler *e) {
  filter_free(&e->hY);
  filter_free(&e->vY);
  filter_free(&e->hC);
  filter_free(&e->vC);
  free(e->tmp);
  e->tmp = NULL;
  e->srcW = e->srcH = 0;
}

static int scalers_init(Scaler *e, int srcW, int srcH) {
  scalers_free(e);
  e->srcW = srcW;
  e->srcH = srcH;
  e->identity = srcW == e->width && srcH == e->height;
  if (e->identity) return 0;
  if (filter_init(&e->hY, srcW, e->width) || filter_init(&e->vY, srcH, e->height) ||
      filter_init(&e->hC, (srcW + 1) / 2, e->width / 2) || filter_init(&e->vC, (srcH + 1) / 2, e->height / 2))
    return -1;
  e->tmp = malloc((size_t)srcH * e->width);
  return e->tmp ? 0 : -1;
}

/**
 * Fills the output planes from the decoder's planes (planar or semi-planar chroma), scaling with Lanczos-3
 * when the sizes differ. Returns -1 if the scalers can't be built.
 */
static int scale_frame(Scaler *s, const uint8_t *y, int yRowStride, const uint8_t *u, const uint8_t *v, int uvRowStride,
                       int uvPixelStride, int srcW, int srcH, uint8_t *const dst[3], const int dstStride[3]) {
  if ((srcW != s->srcW || srcH != s->srcH) && scalers_init(s, srcW, srcH) < 0) return -1;
  int cw = s->width / 2, ch = s->height / 2;
  if (s->identity) {
    copy_plane(y, s->width, s->height, yRowStride, 1, dst[0], dstStride[0]);
    copy_plane(u, cw, ch, uvRowStride, uvPixelStride, dst[1], dstStride[1]);
    copy_plane(v, cw, ch, uvRowStride, uvPixelStride, dst[2], dstStride[2]);
  } else {
    scale_plane(&s->hY, &s->vY, s->tmp, y, srcH, yRowStride, 1, dst[0], dstStride[0]);
    scale_plane(&s->hC, &s->vC, s->tmp, u, (srcH + 1) / 2, uvRowStride, uvPixelStride, dst[1], dstStride[1]);
    scale_plane(&s->hC, &s->vC, s->tmp, v, (srcH + 1) / 2, uvRowStride, uvPixelStride, dst[2], dstStride[2]);
  }
  return 0;
}
