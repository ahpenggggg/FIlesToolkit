// JNI bridge to x264: HandBrake's H.264 encoder.
// Frames arrive as the decoder's YUV 4:2:0 planes (8-bit, or 10-bit P010); hdr.h tone-maps HDR to SDR (or narrows
// 10-bit SDR), scaler.h fits them to the output size with Lanczos-3 (what HandBrake uses) and x264 encodes them at
// constant quality.
#include <jni.h>
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "x264.h"
#include "hdr.h"

typedef struct {
  x264_t *enc;
  x264_picture_t pic;
  Input8 input;
} Encoder;

/** Writes x264's NAL units (Annex B, with start codes) into [out]; returns the byte count or -1 if it doesn't fit. */
static int write_nals(x264_nal_t *nal, int count, uint8_t *out, jlong cap) {
  int size = 0;
  for (int i = 0; i < count; i++) size += nal[i].i_payload;
  if (size > cap) return -1;
  // x264 lays the payloads out back to back, so one copy is enough.
  if (count > 0) memcpy(out, nal[0].p_payload, size);
  return size;
}

static int finish_output(JNIEnv *env, x264_picture_t *out, x264_nal_t *nal, int nals, int frameSize, jobject outBuf,
                         jlongArray meta) {
  if (frameSize <= 0 || nals <= 0) return 0;
  uint8_t *dst = (*env)->GetDirectBufferAddress(env, outBuf);
  jlong cap = (*env)->GetDirectBufferCapacity(env, outBuf);
  int n = write_nals(nal, nals, dst, cap);
  if (n < 0) return -1;
  jlong m[3] = {out->i_pts, out->i_dts, out->b_keyframe ? 1 : 0};
  (*env)->SetLongArrayRegion(env, meta, 0, 3, m);
  return n;
}

JNIEXPORT jlong JNICALL Java_expo_modules_filetoolkit_compress_X264_nativeOpen(JNIEnv *env, jclass cls, jint width,
                                                                               jint height, jint fpsNum, jint fpsDen,
                                                                               jfloat crf, jstring preset,
                                                                               jstring profile, jint level,
                                                                               jint colorMatrix, jboolean fullRange,
                                                                               jint toneMapFrom, jboolean sourceFullRange,
                                                                               jint sarWidth, jint sarHeight) {
  x264_param_t p;
  const char *presetName = (*env)->GetStringUTFChars(env, preset, NULL);
  int bad = x264_param_default_preset(&p, presetName, NULL);
  (*env)->ReleaseStringUTFChars(env, preset, presetName);
  if (bad) return 0;

  p.i_width = width;
  p.i_height = height;
  p.i_csp = X264_CSP_I420;
  p.i_fps_num = fpsNum;
  p.i_fps_den = fpsDen;
  // Phone videos have variable frame timing: pass real timestamps in microseconds.
  p.b_vfr_input = 1;
  p.i_timebase_num = 1;
  p.i_timebase_den = 1000000;
  p.rc.i_rc_method = X264_RC_CRF;
  p.rc.f_rf_constant = crf;
  // Auto-variance AQ biased to dark areas: keeps shadows and smooth skin from banding or smearing.
  p.rc.i_aq_mode = X264_AQ_AUTOVARIANCE_BIASED;
  // HandBrake: a keyframe at least every 10 s, and no closer than 1 s apart.
  int fps = fpsDen > 0 ? (fpsNum + fpsDen / 2) / fpsDen : 30;
  if (fps < 1) fps = 30;
  p.i_keyint_max = fps * 10;
  p.i_keyint_min = fps;
  p.i_threads = X264_THREADS_AUTO;
  p.b_annexb = 1;
  p.b_repeat_headers = 0;
  p.i_log_level = X264_LOG_NONE;
  if (level > 0) p.i_level_idc = level;
  if (colorMatrix == 1) {  // BT.709
    p.vui.i_colorprim = 1;
    p.vui.i_transfer = 1;
    p.vui.i_colmatrix = 1;
  } else if (colorMatrix == 2) {  // BT.601
    p.vui.i_colorprim = 6;
    p.vui.i_transfer = 6;
    p.vui.i_colmatrix = 6;
  }
  p.vui.b_fullrange = fullRange ? 1 : 0;
  if (sarWidth > 0 && sarHeight > 0 && sarWidth != sarHeight) {  // non-square pixels
    p.vui.i_sar_width = sarWidth;
    p.vui.i_sar_height = sarHeight;
  }

  const char *profileName = (*env)->GetStringUTFChars(env, profile, NULL);
  bad = x264_param_apply_profile(&p, profileName);
  (*env)->ReleaseStringUTFChars(env, profile, profileName);
  if (bad) return 0;

  Encoder *e = calloc(1, sizeof(Encoder));
  if (!e) return 0;
  e->input.scaler.width = width;
  e->input.scaler.height = height;
  // HDR becomes BT.709 SDR (see hdr.h).
  if (toneMapFrom) e->input.tm = tonemap_new(toneMapFrom, sourceFullRange);
  e->enc = x264_encoder_open(&p);
  if (!e->enc || (toneMapFrom && !e->input.tm) || x264_picture_alloc(&e->pic, X264_CSP_I420, width, height) < 0) {
    if (e->enc) x264_encoder_close(e->enc);
    input8_free(&e->input);
    free(e);
    return 0;
  }
  return (jlong)(intptr_t)e;
}

/** SPS and PPS, each with its start code, for the MP4 track's codec config. */
JNIEXPORT jobjectArray JNICALL Java_expo_modules_filetoolkit_compress_X264_nativeHeaders(JNIEnv *env, jclass cls,
                                                                                         jlong handle) {
  Encoder *e = (Encoder *)(intptr_t)handle;
  x264_nal_t *nal;
  int count;
  if (x264_encoder_headers(e->enc, &nal, &count) < 0) return NULL;
  jclass byteArray = (*env)->FindClass(env, "[B");
  jobjectArray result = (*env)->NewObjectArray(env, 2, byteArray, NULL);
  for (int i = 0; i < count; i++) {
    int slot = nal[i].i_type == NAL_SPS ? 0 : nal[i].i_type == NAL_PPS ? 1 : -1;
    if (slot < 0) continue;
    jbyteArray arr = (*env)->NewByteArray(env, nal[i].i_payload);
    (*env)->SetByteArrayRegion(env, arr, 0, nal[i].i_payload, (const jbyte *)nal[i].p_payload);
    (*env)->SetObjectArrayElement(env, result, slot, arr);
  }
  return result;
}

/**
 * Encodes one decoded frame. The planes are the decoder's (crop applied by the caller's offsets); [bytes] is 1 for
 * 8-bit samples, 2 for 10-bit P010.
 * Returns the bytes written to [outBuf] (0 while x264 is still buffering frames, -1 on error) and fills
 * [meta] with pts, dts (µs) and keyframe.
 */
JNIEXPORT jint JNICALL Java_expo_modules_filetoolkit_compress_X264_nativeEncode(
    JNIEnv *env, jclass cls, jlong handle, jobject yBuf, jint yOffset, jint yRowStride, jobject uBuf, jint uOffset,
    jobject vBuf, jint vOffset, jint uvRowStride, jint uvPixelStride, jint bytes, jint srcW, jint srcH, jlong ptsUs,
    jobject outBuf, jlongArray meta) {
  Encoder *e = (Encoder *)(intptr_t)handle;
  const uint8_t *y = (const uint8_t *)(*env)->GetDirectBufferAddress(env, yBuf) + yOffset;
  const uint8_t *u = (const uint8_t *)(*env)->GetDirectBufferAddress(env, uBuf) + uOffset;
  const uint8_t *v = (const uint8_t *)(*env)->GetDirectBufferAddress(env, vBuf) + vOffset;
  x264_image_t *img = &e->pic.img;
  int stride[3] = {img->i_stride[0], img->i_stride[1], img->i_stride[2]};
  if (input8_frame(&e->input, y, yRowStride, bytes, u, v, uvRowStride, uvPixelStride, srcW, srcH, img->plane, stride) < 0)
    return -1;
  e->pic.i_pts = ptsUs;
  e->pic.i_type = X264_TYPE_AUTO;
  x264_picture_t out;
  x264_nal_t *nal;
  int nals;
  int size = x264_encoder_encode(e->enc, &nal, &nals, &e->pic, &out);
  if (size < 0) return -1;
  return finish_output(env, &out, nal, nals, size, outBuf, meta);
}

/** Drains frames x264 still holds after the last input; returns 0 when none are left. */
JNIEXPORT jint JNICALL Java_expo_modules_filetoolkit_compress_X264_nativeFlush(JNIEnv *env, jclass cls, jlong handle,
                                                                               jobject outBuf, jlongArray meta) {
  Encoder *e = (Encoder *)(intptr_t)handle;
  while (x264_encoder_delayed_frames(e->enc) > 0) {
    x264_picture_t out;
    x264_nal_t *nal;
    int nals;
    int size = x264_encoder_encode(e->enc, &nal, &nals, NULL, &out);
    if (size < 0) return -1;
    if (size > 0) return finish_output(env, &out, nal, nals, size, outBuf, meta);
  }
  return 0;
}

JNIEXPORT void JNICALL Java_expo_modules_filetoolkit_compress_X264_nativeClose(JNIEnv *env, jclass cls, jlong handle) {
  Encoder *e = (Encoder *)(intptr_t)handle;
  if (!e) return;
  input8_free(&e->input);
  x264_picture_clean(&e->pic);
  x264_encoder_close(e->enc);
  free(e);
}
