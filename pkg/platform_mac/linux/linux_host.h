#ifndef RECOLO_LINUX_HOST_H
#define RECOLO_LINUX_HOST_H

#include "../platform_abi.h"

/* Keep CI, the recovery drills and Blood's headless host dependency-free.
 * The desktop build checks its ELF dependencies, so missing headers can't silently
 * turn a packaged app into a stub. */
#if defined(__linux__) && defined(__has_include)
# if __has_include(<webgpu/webgpu.h>) && __has_include(<xcb/xcb.h>) && \
     __has_include(<ft2build.h>) && __has_include(<hb-ft.h>) && __has_include(<xkbcommon/xkbcommon-keysyms.h>) && \
     __has_include(<webgpu/wgpu.h>) && __has_include(<wayland-client.h>) && \
     __has_include(<xkbcommon/xkbcommon.h>) && __has_include(<gtk/gtk.h>) && \
     __has_include(<gst/gst.h>) && __has_include(<libxml/HTMLparser.h>) && \
     __has_include(<fontconfig/fontconfig.h>) && __has_include(<hb.h>)
#  define RECOLO_LINUX_GUI 1
# endif
#endif
#ifndef RECOLO_LINUX_GUI
# define RECOLO_LINUX_GUI 0
#endif

#if RECOLO_LINUX_GUI
#include <glib.h>
#include <gdk-pixbuf/gdk-pixbuf.h>
bool rl_live(void);
int rl_open_media(const char *vault, const char *relative, size_t length);
int32_t rl_play(const char *vault, const uint8_t *path, size_t length, float rate);
void rl_stop(void);
int32_t rl_audio_state(void);
void rl_place(uint64_t handle, float width, const char *vault);
int32_t rl_document(uint64_t revision, const uint8_t *body, size_t length, bool night);
void rl_dispose(void);

/* Internal renderer. All decoding happens on the worker; upload is UI-thread-only. */
typedef struct {
    unsigned width, height;
    uint8_t *rgba;
    uint32_t warnings;
} RlPixels;
RlPixels *rl_render(const char *vault, const char *html, unsigned width, bool night);
void rl_card_clear_cache(void);
GdkPixbuf *rl_formula(const char *latex, bool display, bool night, unsigned limit);
bool rl_formula_is_cached(const char *latex, bool display, bool night);
void rl_formula_clear(void);
#endif
#endif
