// Lossless JPEG optimisation, as mozjpeg's `jpegtran -copy all` does it: the DCT coefficients are copied untouched
// (so every pixel decodes exactly as before) and only the entropy coding is redone with optimised Huffman tables.
// A baseline JPEG stays baseline (progressive files load blurry-to-sharp and some old devices can't show them); a
// progressive one stays progressive, with mozjpeg's best scans. Every marker (EXIF, ICC profile, XMP, comments,
// JFIF density, Adobe colour transform) is carried over.
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "jpeglib.h"
#include "transupp.h"

typedef struct {
  struct jpeg_error_mgr pub;
  jmp_buf jump;
} ErrorMgr;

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
    if (message && messageLen >= JMSG_LENGTH_MAX) err.pub.format_message((j_common_ptr)&src, message);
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
