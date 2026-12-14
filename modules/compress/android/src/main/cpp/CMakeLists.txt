cmake_minimum_required(VERSION 3.22.1)
project(ftcodecs C CXX)

# Prebuilt x264 for this ABI, from ../../../x264/build.sh.
set(X264_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../../x264/${ANDROID_ABI})
add_library(x264 STATIC IMPORTED)
set_target_properties(x264 PROPERTIES IMPORTED_LOCATION ${X264_DIR}/lib/libx264.a)

add_library(ftx264 SHARED x264_bridge.c)
target_include_directories(ftx264 PRIVATE ${X264_DIR}/include)
target_compile_options(ftx264 PRIVATE -O3 -Wall)
target_link_libraries(ftx264 x264 m)
# 16 KB page size (Android 15+ devices).
target_link_options(ftx264 PRIVATE "-Wl,-z,max-page-size=16384")

# Prebuilt x265 for this ABI, from ../../../x265/build.sh. x265 is C++, so the library links with the C++ runtime
# (the NDK's static libc++, which CMake picks by default).
set(X265_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../../x265/${ANDROID_ABI})
add_library(x265 STATIC IMPORTED)
set_target_properties(x265 PROPERTIES IMPORTED_LOCATION ${X265_DIR}/lib/libx265.a)

add_library(ftx265 SHARED x265_bridge.c)
target_include_directories(ftx265 PRIVATE ${X265_DIR}/include)
target_compile_options(ftx265 PRIVATE -O3 -Wall)
target_link_libraries(ftx265 x265 m dl)
set_target_properties(ftx265 PROPERTIES LINKER_LANGUAGE CXX)
# Keep x265's own symbols inside the library: its Arm64 assembly addresses some of them directly, which the
# linker only allows for symbols that aren't exported.
target_link_options(ftx265 PRIVATE "-Wl,-z,max-page-size=16384" "-Wl,--exclude-libs,ALL")
