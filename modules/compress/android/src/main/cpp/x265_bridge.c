// JNI bridge to x265: the H.265 / HEVC encoder HandBrake uses, 8-bit or 10-bit (Main10, for HDR).
// Frames arrive as the decoder's YUV 4:2:0 planes (8-bit, or 10-bit P010). For 8-bit output, hdr.h tone-maps HDR
// to SDR (or narrows 10-bit SDR) and scaler.h fits the picture to the output size; for 10-bit output, the samples
// go in as they are. x265 encodes them at constant quality (CRF).
#include <jni.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "x265.h"
#include "hdr.h"

typedef struct {
  const x265_api *api;
  x265_encoder *enc;
  x265_param *param;
  x265_picture *pic;
  int bitDepth;
  int width, height;
  void *planes[3];
  int strides[3];  // in samples
  Input8 input;
} Encoder;

/** Copies the NAL units (Annex B, with start codes) into [outBuf]; fills [meta] with pts, dts (µs) and keyframe. */
static int finish_output(JNIEnv *env, x265_picture *out, x265_nal *nal, uint32_t nals, jobject outBuf, jlongArray meta) {
  if (nals == 0) return 0;
  uint8_t *dst = (*env)->GetDirectBufferAddress(env, outBuf);
  jlong cap = (*env)->GetDirectBufferCapacity(env, outBuf);
  jlong size = 0;
  for (uint32_t i = 0; i < nals; i++) {
    if (size + nal[i].sizeBytes > cap) return -1;
    memcpy(dst + size, nal[i].payload, nal[i].sizeBytes);
    size += nal[i].sizeBytes;
  }
  int key = out->sliceType == X265_TYPE_IDR || out->sliceType == X265_TYPE_I;
  jlong m[3] = {out->pts, out->dts, key ? 1 : 0};
  (*env)->SetLongArrayRegion(env, meta, 0, 3, m);
  return (int)size;
}

static void encoder_free(Encoder *e) {
  if (!e) return;
  if (e->api) {
    if (e->enc) e->api->encoder_close(e->enc);
    if (e->pic) e->api->picture_free(e->pic);
    if (e->param) e->api->param_free(e->param);
  }
  for (int i = 0; i < 3; i++) free(e->planes[i]);
  input8_free(&e->input);
  free(e);
}

/**
 * [colorMatrix]: 0 unknown, 1 BT.709, 2 BT.601, 3 BT.2020. [transfer]: the output's transfer, 0 for SDR, 16 PQ or
 * 18 HLG (10-bit only). [toneMapFrom]: the source's HDR transfer (16 / 18) when HDR is turned into 8-bit SDR, else 0;
 * [sourceFullRange] is the source's range for it. [masterDisplay] ("G(x,y)B(x,y)R(x,y)WP(x,y)L(max,min)") and
 * [maxCll] / [maxFall] are the HDR10 metadata to carry over, when known. [sarWidth]:[sarHeight] is the pixel aspect
 * ratio, 1:1 for square pixels.
 */
JNIEXPORT jlong JNICALL Java_expo_modules_filetoolkit_compress_X265_nativeOpen(
    JNIEnv *env, jclass cls, jint width, jint height, jint fpsNum, jint fpsDen, jfloat crf, jstring preset, jint colorMatrix,
    jboolean fullRange, jint bitDepth, jint transfer, jint toneMapFrom, jboolean sourceFullRange, jstring masterDisplay,
    jint maxCll, jint maxFall, jint sarWidth, jint sarHeight) {
  Encoder *e = calloc(1, sizeof(Encoder));
  if (!e) return 0;
  e->bitDepth = bitDepth == 10 ? 10 : 8;
  e->width = width;
  e->height = height;
  e->api = x265_api_get(e->bitDepth);
  if (!e->api || !(e->param = e->api->param_alloc())) {
    encoder_free(e);
    return 0;
  }
  x265_param *p = e->param;
  const char *presetName = (*env)->GetStringUTFChars(env, preset, NULL);
  int bad = e->api->param_default_preset(p, presetName, NULL);
  (*env)->ReleaseStringUTFChars(env, preset, presetName);
  if (bad < 0) {
    encoder_free(e);
    return 0;
  }

  p->sourceWidth = width;
  p->sourceHeight = height;
  p->internalCsp = X265_CSP_I420;
  p->internalBitDepth = e->bitDepth;
  p->sourceBitDepth = e->bitDepth;
  p->fpsNum = fpsNum;
  p->fpsDenom = fpsDen;
  p->rc.rateControlMode = X265_RC_CRF;
  p->rc.rfConstant = crf;
  // Auto-variance AQ biased to dark areas: keeps shadows and smooth skin from banding or smearing.
  p->rc.aqMode = X265_AQ_AUTO_VARIANCE_BIASED;
  // As with x264: a keyframe at least every 10 s, and no closer than 1 s apart.
  int fps = fpsDen > 0 ? (fpsNum + fpsDen / 2) / fpsDen : 30;
  if (fps < 1) fps = 30;
  p->keyframeMax = fps * 10;
  p->keyframeMin = fps;
  p->bRepeatHeaders = 0;
  p->bAnnexB = 1;
  p->logLevel = X265_LOG_NONE;
  p->bEnablePsnr = 0;
  p->bEnableSsim = 0;
  if (colorMatrix >= 1 && colorMatrix <= 3) {
    int c = colorMatrix == 1 ? 1 : colorMatrix == 2 ? 6 : 9;  // BT.709, BT.601, BT.2020
    p->vui.bEnableVideoSignalTypePresentFlag = 1;
    p->vui.bEnableColorDescriptionPresentFlag = 1;
    p->vui.colorPrimaries = c;
    p->vui.transferCharacteristics = colorMatrix == 3 ? (transfer ? transfer : 14) : c;
    p->vui.matrixCoeffs = c;
  }
  if (sarWidth > 0 && sarHeight > 0 && sarWidth != sarHeight) {  // non-square pixels
    p->vui.aspectRatioIdc = X265_EXTENDED_SAR;
    p->vui.sarWidth = sarWidth;
    p->vui.sarHeight = sarHeight;
  }
  if (fullRange) {
    p->vui.bEnableVideoSignalTypePresentFlag = 1;
    p->vui.bEnableVideoFullRangeFlag = 1;
  }
  if (e->bitDepth == 10 && transfer == TRANSFER_PQ) {
    char cll[32];
    if (masterDisplay) {
      const char *md = (*env)->GetStringUTFChars(env, masterDisplay, NULL);
      e->api->param_parse(p, "master-display", md);
      (*env)->ReleaseStringUTFChars(env, masterDisplay, md);
    }
    if (maxCll > 0 || maxFall > 0) {
      snprintf(cll, sizeof(cll), "%d,%d", maxCll, maxFall);
      e->api->param_parse(p, "max-cll", cll);
    }
    p->bEmitHDR10SEI = 1;
  }
  if (e->api->param_apply_profile(p, e->bitDepth == 10 ? "main10" : "main") < 0) {
    encoder_free(e);
    return 0;
  }

  if (e->bitDepth == 8 && toneMapFrom) {
    e->input.tm = tonemap_new(toneMapFrom, sourceFullRange);
    if (!e->input.tm) {
      encoder_free(e);
      return 0;
    }
  }
  e->input.scaler.width = width;
  e->input.scaler.height = height;
  size_t sample = e->bitDepth == 10 ? 2 : 1;
  e->strides[0] = width;
  e->strides[1] = e->strides[2] = width / 2;
  e->planes[0] = malloc((size_t)width * height * sample);
  e->planes[1] = malloc((size_t)(width / 2) * (height / 2) * sample);
  e->planes[2] = malloc((size_t)(width / 2) * (height / 2) * sample);
  e->pic = e->api->picture_alloc();
  if (!e->planes[0] || !e->planes[1] || !e->planes[2] || !e->pic) {
    encoder_free(e);
    return 0;
  }
  e->api->picture_init(p, e->pic);
  e->pic->bitDepth = e->bitDepth;
  for (int i = 0; i < 3; i++) {
    e->pic->planes[i] = e->planes[i];
    e->pic->stride[i] = (int)(e->strides[i] * sample);  // x265 wants bytes
  }
  e->enc = e->api->encoder_open(p);
  if (!e->enc) {
    encoder_free(e);
    return 0;
  }
  return (jlong)(intptr_t)e;
}

/** VPS, SPS and PPS, each with its start code, back to back: the MP4 track's csd-0. */
JNIEXPORT jbyteArray JNICALL Java_expo_modules_filetoolkit_compress_X265_nativeHeaders(JNIEnv *env, jclass cls,
                                                                                       jlong handle) {
  Encoder *e = (Encoder *)(intptr_t)handle;
  x265_nal *nal;
  uint32_t count;
  if (e->api->encoder_headers(e->enc, &nal, &count) < 0) return NULL;
  jsize total = 0;
  for (uint32_t i = 0; i < count; i++) {
    int t = nal[i].type;
    if (t == NAL_UNIT_VPS || t == NAL_UNIT_SPS || t == NAL_UNIT_PPS) total += (jsize)nal[i].sizeBytes;
  }
  jbyteArray arr = (*env)->NewByteArray(env, total);
  jsize at = 0;
  for (uint32_t i = 0; i < count; i++) {
    int t = nal[i].type;
    if (t != NAL_UNIT_VPS && t != NAL_UNIT_SPS && t != NAL_UNIT_PPS) continue;
    (*env)->SetByteArrayRegion(env, arr, at, (jsize)nal[i].sizeBytes, (const jbyte *)nal[i].payload);
    at += (jsize)nal[i].sizeBytes;
  }
  return arr;
}

/**
 * Encodes one decoded frame; [bytes] is 1 for 8-bit samples, 2 for 10-bit P010. Returns the bytes written to
 * [outBuf] (0 while x265 is still buffering frames, -1 on error) and fills [meta] with pts, dts (µs) and keyframe.
 */
JNIEXPORT jint JNICALL Java_expo_modules_filetoolkit_compress_X265_nativeEncode(
    JNIEnv *env, jclass cls, jlong handle, jobject yBuf, jint yOffset, jint yRowStride, jobject uBuf, jint uOffset,
    jobject vBuf, jint vOffset, jint uvRowStride, jint uvPixelStride, jint bytes, jint srcW, jint srcH, jlong ptsUs,
    jobject outBuf, jlongArray meta) {
  Encoder *e = (Encoder *)(intptr_t)handle;
  const uint8_t *y = (const uint8_t *)(*env)->GetDirectBufferAddress(env, yBuf) + yOffset;
  const uint8_t *u = (const uint8_t *)(*env)->GetDirectBufferAddress(env, uBuf) + uOffset;
  const uint8_t *v = (const uint8_t *)(*env)->GetDirectBufferAddress(env, vBuf) + vOffset;
  if (e->bitDepth == 10) {
    widen_frame(y, yRowStride, bytes, u, v, uvRowStride, uvPixelStride, srcW, srcH, (uint16_t *const *)e->planes, e->strides,
                e->width, e->height);
  } else if (input8_frame(&e->input, y, yRowStride, bytes, u, v, uvRowStride, uvPixelStride, srcW, srcH,
                          (uint8_t *const *)e->planes, e->strides) < 0) {
    return -1;
  }
  e->pic->pts = ptsUs;
  e->pic->sliceType = X265_TYPE_AUTO;
  x265_picture out;
  x265_nal *nal;
  uint32_t nals = 0;
  int got = e->api->encoder_encode(e->enc, &nal, &nals, e->pic, &out);
  if (got < 0) return -1;
  if (got == 0) return 0;
  return finish_output(env, &out, nal, nals, outBuf, meta);
}

/** Drains frames x265 still holds after the last input; returns 0 when none are left. */
JNIEXPORT jint JNICALL Java_expo_modules_filetoolkit_compress_X265_nativeFlush(JNIEnv *env, jclass cls, jlong handle,
                                                                               jobject outBuf, jlongArray meta) {
  Encoder *e = (Encoder *)(intptr_t)handle;
  x265_picture out;
  x265_nal *nal;
  uint32_t nals = 0;
  int got = e->api->encoder_encode(e->enc, &nal, &nals, NULL, &out);
  if (got < 0) return -1;
  if (got == 0) return 0;
  return finish_output(env, &out, nal, nals, outBuf, meta);
}

JNIEXPORT void JNICALL Java_expo_modules_filetoolkit_compress_X265_nativeClose(JNIEnv *env, jclass cls, jlong handle) {
  encoder_free((Encoder *)(intptr_t)handle);
}
