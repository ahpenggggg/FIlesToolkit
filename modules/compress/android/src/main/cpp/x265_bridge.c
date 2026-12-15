// JNI bridge to x265: the H.265 / HEVC encoder HandBrake uses.
// Frames arrive as the decoder's YUV 4:2:0 planes; scaler.h fits them to the output size with Lanczos-3
// (what HandBrake uses) and x265 encodes them at constant quality (CRF).
#include <jni.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "x265.h"
#include "scaler.h"

typedef struct {
  x265_encoder *enc;
  x265_param *param;
  x265_picture *pic;
  uint8_t *planes[3];
  int strides[3];
  Scaler scaler;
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
  if (e->enc) x265_encoder_close(e->enc);
  if (e->pic) x265_picture_free(e->pic);
  if (e->param) x265_param_free(e->param);
  for (int i = 0; i < 3; i++) free(e->planes[i]);
  scalers_free(&e->scaler);
  free(e);
}

JNIEXPORT jlong JNICALL Java_expo_modules_filetoolkit_compress_X265_nativeOpen(JNIEnv *env, jclass cls, jint width,
                                                                               jint height, jint fpsNum, jint fpsDen,
                                                                               jfloat crf, jstring preset,
                                                                               jint colorMatrix, jboolean fullRange) {
  Encoder *e = calloc(1, sizeof(Encoder));
  if (!e) return 0;
  e->param = x265_param_alloc();
  if (!e->param) {
    encoder_free(e);
    return 0;
  }
  x265_param *p = e->param;
  const char *presetName = (*env)->GetStringUTFChars(env, preset, NULL);
  int bad = x265_param_default_preset(p, presetName, NULL);
  (*env)->ReleaseStringUTFChars(env, preset, presetName);
  if (bad < 0) {
    encoder_free(e);
    return 0;
  }

  p->sourceWidth = width;
  p->sourceHeight = height;
  p->internalCsp = X265_CSP_I420;
  p->internalBitDepth = 8;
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
  if (colorMatrix == 1 || colorMatrix == 2) {
    int c = colorMatrix == 1 ? 1 : 6;  // BT.709 or BT.601
    p->vui.bEnableVideoSignalTypePresentFlag = 1;
    p->vui.bEnableColorDescriptionPresentFlag = 1;
    p->vui.colorPrimaries = c;
    p->vui.transferCharacteristics = c;
    p->vui.matrixCoeffs = c;
  }
  if (fullRange) {
    p->vui.bEnableVideoSignalTypePresentFlag = 1;
    p->vui.bEnableVideoFullRangeFlag = 1;
  }
  if (x265_param_apply_profile(p, "main") < 0) {
    encoder_free(e);
    return 0;
  }

  e->scaler.width = width;
  e->scaler.height = height;
  e->strides[0] = width;
  e->strides[1] = e->strides[2] = width / 2;
  e->planes[0] = malloc((size_t)width * height);
  e->planes[1] = malloc((size_t)(width / 2) * (height / 2));
  e->planes[2] = malloc((size_t)(width / 2) * (height / 2));
  e->pic = x265_picture_alloc();
  if (!e->planes[0] || !e->planes[1] || !e->planes[2] || !e->pic) {
    encoder_free(e);
    return 0;
  }
  x265_picture_init(p, e->pic);
  for (int i = 0; i < 3; i++) {
    e->pic->planes[i] = e->planes[i];
    e->pic->stride[i] = e->strides[i];
  }
  e->enc = x265_encoder_open(p);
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
  if (x265_encoder_headers(e->enc, &nal, &count) < 0) return NULL;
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
 * Encodes one decoded frame. Returns the bytes written to [outBuf] (0 while x265 is still buffering frames,
 * -1 on error) and fills [meta] with pts, dts (µs) and keyframe.
 */
JNIEXPORT jint JNICALL Java_expo_modules_filetoolkit_compress_X265_nativeEncode(
    JNIEnv *env, jclass cls, jlong handle, jobject yBuf, jint yOffset, jint yRowStride, jobject uBuf, jint uOffset,
    jobject vBuf, jint vOffset, jint uvRowStride, jint uvPixelStride, jint srcW, jint srcH, jlong ptsUs, jobject outBuf,
    jlongArray meta) {
  Encoder *e = (Encoder *)(intptr_t)handle;
  const uint8_t *y = (const uint8_t *)(*env)->GetDirectBufferAddress(env, yBuf) + yOffset;
  const uint8_t *u = (const uint8_t *)(*env)->GetDirectBufferAddress(env, uBuf) + uOffset;
  const uint8_t *v = (const uint8_t *)(*env)->GetDirectBufferAddress(env, vBuf) + vOffset;
  if (scale_frame(&e->scaler, y, yRowStride, u, v, uvRowStride, uvPixelStride, srcW, srcH, e->planes, e->strides) < 0)
    return -1;
  e->pic->pts = ptsUs;
  e->pic->sliceType = X265_TYPE_AUTO;
  x265_picture out;
  x265_nal *nal;
  uint32_t nals = 0;
  int got = x265_encoder_encode(e->enc, &nal, &nals, e->pic, &out);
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
  int got = x265_encoder_encode(e->enc, &nal, &nals, NULL, &out);
  if (got < 0) return -1;
  if (got == 0) return 0;
  return finish_output(env, &out, nal, nals, outBuf, meta);
}

JNIEXPORT void JNICALL Java_expo_modules_filetoolkit_compress_X265_nativeClose(JNIEnv *env, jclass cls, jlong handle) {
  encoder_free((Encoder *)(intptr_t)handle);
}
