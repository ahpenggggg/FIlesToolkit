// Lossless JPEG optimisation, as mozjpeg's `jpegtran -copy all` does it: the DCT coefficients are copied untouched
// (so every pixel decodes exactly as before) and only the entropy coding is redone with optimised Huffman tables.
// A baseline JPEG stays baseline (progressive files load blurry-to-sharp and some old devices can't show them); a
// progressive one stays progressive, with mozjpeg's best scans. Every marker (EXIF, ICC profile, XMP, comments,
// JFIF density, Adobe colour transform) is carried over.
#include <math.h>
#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "jpeglib.h"
#include "transupp.h"

typedef struct {
  struct jpeg_error_mgr pub;
  jmp_buf jump;
  const char *why;  // set by bail(), shown instead of libjpeg's message
} ErrorMgr;

static void bail(void *cinfo, const char *why) {
  ErrorMgr *e = (ErrorMgr *)((j_common_ptr)cinfo)->err;
  e->why = why;
  longjmp(e->jump, 1);
}

static void fail(j_common_ptr cinfo) {
  longjmp(((ErrorMgr *)cinfo->err)->jump, 1);
}

// Warnings (a corrupt but readable file) are not errors: say nothing and carry on.
static void quiet(j_common_ptr cinfo, int level) {
  (void)cinfo;
  (void)level;
}

/**
 * Whether [check] (the new file, its header read) holds exactly the coefficients in [coef] of [src]: same size,
 * colour space, coding mode (baseline or progressive), components, sampling, quantisation tables and every DCT
 * coefficient. Equal coefficients decode to equal pixels.
 */
static int same_coefficients(j_decompress_ptr src, jvirt_barray_ptr *coef, j_decompress_ptr check, jvirt_barray_ptr *checkCoef) {
  if (src->num_components != check->num_components || src->image_width != check->image_width ||
      src->image_height != check->image_height || src->progressive_mode != check->progressive_mode ||
      src->jpeg_color_space != check->jpeg_color_space)
    return 0;
  for (int ci = 0; ci < src->num_components; ci++) {
    jpeg_component_info *a = &src->comp_info[ci], *b = &check->comp_info[ci];
    if (a->h_samp_factor != b->h_samp_factor || a->v_samp_factor != b->v_samp_factor ||
        a->width_in_blocks != b->width_in_blocks || a->height_in_blocks != b->height_in_blocks)
      return 0;
    JQUANT_TBL *qa = a->quant_table, *qb = b->quant_table;
    if (!qa || !qb || memcmp(qa->quantval, qb->quantval, sizeof(qa->quantval)) != 0) return 0;
    for (JDIMENSION row = 0; row < a->height_in_blocks; row++) {
      JBLOCKARRAY ra = src->mem->access_virt_barray((j_common_ptr)src, coef[ci], row, 1, FALSE);
      JBLOCKARRAY rb = check->mem->access_virt_barray((j_common_ptr)check, checkCoef[ci], row, 1, FALSE);
      if (memcmp(ra[0], rb[0], sizeof(JBLOCK) * a->width_in_blocks) != 0) return 0;
    }
  }
  return 1;
}

/**
 * Optimises the JPEG in [in] ([inLen] bytes), then reads the result back and checks its coefficients match. On
 * success returns 0 and sets [*out] (free with ft_jpeg_free) and
 * [*outLen]; returns -2 when the check finds a difference (nothing is returned); on failure returns -1 and writes a message into [message] (at least JMSG_LENGTH_MAX bytes).
 */
int ft_jpeg_optimize(const unsigned char *in, unsigned long inLen, unsigned char **out, unsigned long *outLen, char *message,
                     int messageLen) {
  struct jpeg_decompress_struct src;
  struct jpeg_compress_struct dst;
  struct jpeg_decompress_struct check;
  ErrorMgr err;
  err.why = NULL;
  unsigned char *buffer = NULL;
  unsigned long size = 0;

  // Zeroed, so a failure before both are created destroys nothing that isn't there.
  memset(&src, 0, sizeof(src));
  memset(&dst, 0, sizeof(dst));
  memset(&check, 0, sizeof(check));
  src.err = jpeg_std_error(&err.pub);
  dst.err = &err.pub;
  check.err = &err.pub;
  err.pub.error_exit = fail;
  err.pub.emit_message = quiet;
  if (setjmp(err.jump)) {
    if (message && err.why) snprintf(message, messageLen, "%s", err.why);
    else if (message && messageLen >= JMSG_LENGTH_MAX) err.pub.format_message((j_common_ptr)&src, message);
    jpeg_destroy_decompress(&check);
    jpeg_destroy_compress(&dst);
    jpeg_destroy_decompress(&src);
    free(buffer);
    return -1;
  }
  jpeg_create_decompress(&src);
  jpeg_create_compress(&dst);

  jpeg_mem_src(&src, in, inLen);
  jcopy_markers_setup(&src, JCOPYOPT_ALL);
  jpeg_read_header(&src, TRUE);
  jvirt_barray_ptr *coefficients = jpeg_read_coefficients(&src);

  jpeg_copy_critical_parameters(&src, &dst);
  dst.optimize_coding = TRUE;
  if (src.progressive_mode) {
    jpeg_simple_progression(&dst);
  } else {
    // mozjpeg's defaults make every file progressive: keep a baseline file baseline (one sequential scan).
    jpeg_c_set_bool_param(&dst, JBOOLEAN_OPTIMIZE_SCANS, FALSE);
    dst.num_scans = 0;
    dst.scan_info = NULL;
  }
  jpeg_mem_dest(&dst, &buffer, &size);
  jpeg_write_coefficients(&dst, coefficients);
  jcopy_markers_execute(&src, &dst, JCOPYOPT_ALL);
  jpeg_finish_compress(&dst);

  // Read the result back and compare, while the source's coefficients are still in memory.
  jpeg_create_decompress(&check);
  jpeg_mem_src(&check, buffer, size);
  jpeg_read_header(&check, TRUE);
  jvirt_barray_ptr *checkCoef = jpeg_read_coefficients(&check);
  int same = same_coefficients(&src, coefficients, &check, checkCoef);
  jpeg_destroy_decompress(&check);

  jpeg_finish_decompress(&src);
  jpeg_destroy_compress(&dst);
  jpeg_destroy_decompress(&src);
  if (!same) {
    free(buffer);
    return -2;
  }
  *out = buffer;
  *outLen = size;
  return 0;
}

void ft_jpeg_free(unsigned char *buffer) {
  free(buffer);
}

/** The picture's size, components and whether it can be downscaled here (YCbCr or greyscale). 0, or -1 if unreadable. */
int ft_jpeg_info(const unsigned char *in, unsigned long inLen, int *width, int *height, int *scalable) {
  struct jpeg_decompress_struct src;
  ErrorMgr err;
  err.why = NULL;
  memset(&src, 0, sizeof(src));
  src.err = jpeg_std_error(&err.pub);
  err.pub.error_exit = fail;
  err.pub.emit_message = quiet;
  if (setjmp(err.jump)) {
    jpeg_destroy_decompress(&src);
    return -1;
  }
  jpeg_create_decompress(&src);
  jpeg_mem_src(&src, in, inLen);
  jpeg_read_header(&src, TRUE);
  *width = (int)src.image_width;
  *height = (int)src.image_height;
  *scalable = (src.jpeg_color_space == JCS_YCbCr && src.num_components == 3) ||
              (src.jpeg_color_space == JCS_GRAYSCALE && src.num_components == 1);
  jpeg_destroy_decompress(&src);
  return 0;
}

// ---------- downscaling ----------

static double lanczos3(double x) {
  if (x == 0) return 1.0;
  if (x <= -3 || x >= 3) return 0.0;
  double px = M_PI * x;
  return 3 * sin(px) * sin(px / 3) / (px * px);
}

typedef struct {
  int first, count;
  float *weights;
} Taps;

/** Lanczos-3 weights for each output position along one axis, widened when shrinking so the filter also smooths. */
static Taps *taps(int src, int dst) {
  Taps *t = calloc(dst, sizeof(Taps));
  if (!t) return NULL;
  double scale = (double)src / dst, stretch = scale > 1 ? scale : 1, support = 3 * stretch;
  for (int i = 0; i < dst; i++) {
    double center = (i + 0.5) * scale - 0.5;
    int first = (int)floor(center - support) + 1, last = (int)floor(center + support);
    int n = last - first + 1;
    t[i].first = first;
    t[i].count = n;
    t[i].weights = malloc(sizeof(float) * n);
    if (!t[i].weights) return t;  // caller checks every row
    double sum = 0;
    for (int k = 0; k < n; k++) sum += lanczos3((first + k - center) / stretch);
    for (int k = 0; k < n; k++) t[i].weights[k] = (float)(lanczos3((first + k - center) / stretch) / sum);
  }
  return t;
}

static void free_taps(Taps *t, int n) {
  if (!t) return;
  for (int i = 0; i < n; i++) free(t[i].weights);
  free(t);
}

static int taps_ok(const Taps *t, int n) {
  if (!t) return 0;
  for (int i = 0; i < n; i++)
    if (!t[i].weights) return 0;
  return 1;
}

/**
 * Resizes [srcW]×[srcH] interleaved 8-bit pixels with [c] channels to [dstW]×[dstH] with Lanczos-3. Works on whatever
 * the channels hold: here Y, Cb, Cr straight from the JPEG, so no colour conversion is added. Edges repeat the last
 * pixel. Returns NULL when out of memory.
 */
static unsigned char *resize(const unsigned char *srcPx, int srcW, int srcH, int c, int dstW, int dstH) {
  Taps *tx = taps(srcW, dstW), *ty = taps(srcH, dstH);
  // The horizontal pass, kept as 16-bit fixed point (×64: Lanczos overshoots a little past 0–255) to halve memory.
  short *tmp = malloc(sizeof(short) * (size_t)dstW * srcH * c);
  unsigned char *out = malloc((size_t)dstW * dstH * c);
  if (!taps_ok(tx, dstW) || !taps_ok(ty, dstH) || !tmp || !out) {
    free_taps(tx, dstW);
    free_taps(ty, dstH);
    free(tmp);
    free(out);
    return NULL;
  }
  for (int y = 0; y < srcH; y++) {
    const unsigned char *in = srcPx + (size_t)y * srcW * c;
    short *row = tmp + (size_t)y * dstW * c;
    for (int x = 0; x < dstW; x++) {
      const Taps *t = &tx[x];
      for (int ch = 0; ch < c; ch++) {
        float acc = 0;
        for (int k = 0; k < t->count; k++) {
          int s = t->first + k;
          s = s < 0 ? 0 : s >= srcW ? srcW - 1 : s;
          acc += t->weights[k] * in[(size_t)s * c + ch];
        }
        float v = acc * 64;
        row[(size_t)x * c + ch] = (short)(v < -32768 ? -32768 : v > 32767 ? 32767 : lrintf(v));
      }
    }
  }
  for (int y = 0; y < dstH; y++) {
    const Taps *t = &ty[y];
    unsigned char *o = out + (size_t)y * dstW * c;
    for (int i = 0; i < dstW * c; i++) {
      float acc = 0;
      for (int k = 0; k < t->count; k++) {
        int s = t->first + k;
        s = s < 0 ? 0 : s >= srcH ? srcH - 1 : s;
        acc += t->weights[k] * tmp[(size_t)s * dstW * c + i];
      }
      float v = acc / 64 + 0.5f;
      o[i] = (unsigned char)(v < 0 ? 0 : v > 255 ? 255 : v);
    }
  }
  free_taps(tx, dstW);
  free_taps(ty, dstH);
  free(tmp);
  return out;
}

/**
 * Downscales the JPEG in [in] to [dstW]×[dstH] and encodes it again at [quality] with mozjpeg: the same colour space
 * (YCbCr or greyscale, never through RGB), chroma subsampling and coding mode (baseline or progressive) as the
 * original, every marker kept. The decoder's DCT scaling does the first, cheap part of the shrink (to the smallest
 * eighth still at least twice the target), Lanczos-3 the rest. The result is decoded again and must be within [minPsnr] dB
 * of the resized picture (a guard against a broken encode, not a quality setting).
 * Returns 0 with [*out] (free with ft_jpeg_free), -1 on error (message), -3 if not YCbCr/greyscale.
 */
int ft_jpeg_downscale(const unsigned char *in, unsigned long inLen, int dstW, int dstH, int quality, double minPsnr,
                      unsigned char **out, unsigned long *outLen, char *message, int messageLen) {
  struct jpeg_decompress_struct src;
  struct jpeg_compress_struct dst;
  struct jpeg_decompress_struct check;
  ErrorMgr err;
  err.why = NULL;
  unsigned char *volatile decoded = NULL;
  unsigned char *volatile scaled = NULL;
  unsigned char *volatile row = NULL;
  unsigned char *buffer = NULL;
  unsigned long size = 0;

  memset(&src, 0, sizeof(src));
  memset(&dst, 0, sizeof(dst));
  memset(&check, 0, sizeof(check));
  src.err = jpeg_std_error(&err.pub);
  dst.err = &err.pub;
  check.err = &err.pub;
  err.pub.error_exit = fail;
  err.pub.emit_message = quiet;
  if (setjmp(err.jump)) {
    if (message && err.why) snprintf(message, messageLen, "%s", err.why);
    else if (message && messageLen >= JMSG_LENGTH_MAX) err.pub.format_message((j_common_ptr)&src, message);
    jpeg_destroy_decompress(&check);
    jpeg_destroy_compress(&dst);
    jpeg_destroy_decompress(&src);
    free(decoded);
    free(scaled);
    free(row);
    free(buffer);
    return -1;
  }
  jpeg_create_decompress(&src);
  jpeg_mem_src(&src, in, inLen);
  jcopy_markers_setup(&src, JCOPYOPT_ALL);
  jpeg_read_header(&src, TRUE);
  int c = src.num_components;
  int ycc = src.jpeg_color_space == JCS_YCbCr && c == 3;
  int gray = src.jpeg_color_space == JCS_GRAYSCALE && c == 1;
  if (!ycc && !gray) {
    jpeg_destroy_decompress(&src);
    return -3;
  }
  int progressive = src.progressive_mode;
  int hs[3], vs[3];
  for (int i = 0; i < c; i++) {
    hs[i] = src.comp_info[i].h_samp_factor;
    vs[i] = src.comp_info[i].v_samp_factor;
  }
  src.out_color_space = src.jpeg_color_space;  // YCbCr stays YCbCr
  src.scale_denom = 8;
  src.scale_num = 8;
  // The decoder's DCT scaling shrinks only to twice the target at most; Lanczos does the rest, so detail comes out
  // as sharp as from a full-size decode.
  for (int m = 1; m <= 8; m++) {
    if ((long)src.image_width * m >= (long)dstW * 16 && (long)src.image_height * m >= (long)dstH * 16) {
      src.scale_num = m;
      break;
    }
  }
  jpeg_start_decompress(&src);
  int w = (int)src.output_width, h = (int)src.output_height;
  decoded = malloc((size_t)w * h * c);
  if (!decoded) bail(&src, "Not enough memory");
  while (src.output_scanline < src.output_height) {
    JSAMPROW r = decoded + (size_t)src.output_scanline * w * c;
    jpeg_read_scanlines(&src, &r, 1);
  }
  scaled = resize(decoded, w, h, c, dstW, dstH);
  if (!scaled) bail(&src, "Not enough memory");
  free(decoded);
  decoded = NULL;

  jpeg_create_compress(&dst);
  jpeg_mem_dest(&dst, &buffer, &size);
  dst.image_width = dstW;
  dst.image_height = dstH;
  dst.input_components = c;
  dst.in_color_space = ycc ? JCS_YCbCr : JCS_GRAYSCALE;
  jpeg_set_defaults(&dst);
  jpeg_set_colorspace(&dst, dst.in_color_space);
  for (int i = 0; i < c; i++) {
    dst.comp_info[i].h_samp_factor = hs[i];
    dst.comp_info[i].v_samp_factor = vs[i];
  }
  jpeg_set_quality(&dst, quality, TRUE);
  dst.optimize_coding = TRUE;
  if (progressive) {
    jpeg_simple_progression(&dst);
  } else {
    jpeg_c_set_bool_param(&dst, JBOOLEAN_OPTIMIZE_SCANS, FALSE);
    dst.num_scans = 0;
    dst.scan_info = NULL;
  }
  // The same JFIF header as the original (the copied markers skip theirs when this is written).
  dst.write_JFIF_header = src.saw_JFIF_marker;
  if (src.saw_JFIF_marker) {
    dst.JFIF_major_version = src.JFIF_major_version;
    dst.JFIF_minor_version = src.JFIF_minor_version;
    dst.density_unit = src.density_unit;
    dst.X_density = src.X_density;
    dst.Y_density = src.Y_density;
  }
  // The original Adobe marker (it says YCbCr, as here) is copied where it was, after the EXIF, rather than written
  // first: readers look for the EXIF right after the start (or the JFIF header).
  dst.write_Adobe_marker = FALSE;
  jpeg_start_compress(&dst, TRUE);
  jcopy_markers_execute(&src, &dst, JCOPYOPT_ALL);
  while (dst.next_scanline < dst.image_height) {
    JSAMPROW r = scaled + (size_t)dst.next_scanline * dstW * c;
    jpeg_write_scanlines(&dst, &r, 1);
  }
  jpeg_finish_compress(&dst);
  jpeg_destroy_compress(&dst);
  jpeg_abort_decompress(&src);
  jpeg_destroy_decompress(&src);

  // Decode the result and compare with what was encoded.
  jpeg_create_decompress(&check);
  jpeg_mem_src(&check, buffer, size);
  jpeg_read_header(&check, TRUE);
  check.out_color_space = check.jpeg_color_space;
  jpeg_start_decompress(&check);
  if ((int)check.output_width != dstW || (int)check.output_height != dstH || check.output_components != c) {
    bail(&check, "The re-encoded picture came out the wrong size");
  }
  row = malloc((size_t)dstW * c);
  if (!row) bail(&check, "Not enough memory");
  double se = 0;
  while (check.output_scanline < check.output_height) {
    size_t y = check.output_scanline;
    JSAMPROW r = row;
    jpeg_read_scanlines(&check, &r, 1);
    const unsigned char *want = scaled + y * dstW * c;
    for (int x = 0; x < dstW * c; x += c) {  // luma (or grey) only
      double d = (double)row[x] - want[x];
      se += d * d;
    }
  }
  jpeg_finish_decompress(&check);
  jpeg_destroy_decompress(&check);
  free(row);
  row = NULL;
  free(scaled);
  scaled = NULL;
  double mse = se / ((double)dstW * dstH);
  double psnr = mse <= 0 ? 99 : 10 * log10(255.0 * 255.0 / mse);
  if (psnr < minPsnr) {
    free(buffer);
    if (message && messageLen > 0) snprintf(message, messageLen, "The re-encoded picture checked at %.1f dB, below %.0f", psnr, minPsnr);
    return -1;
  }
  *out = buffer;
  *outLen = size;
  return 0;
}
