#define _GNU_SOURCE
#include "linux_host.h"

static bool zh = true;
void recolo_mac_surface_preferences(uint8_t chinese, uint8_t reduced_motion) {
    (void)reduced_motion;
    zh = chinese != 0;
}
uint8_t recolo_mac_surface_chinese(void) { return zh; }
uint32_t recolo_mac_surface_updater(uint32_t action, uint8_t blocked) {
    (void)action; (void)blocked; return RECOLO_UPDATER_ABSENT;
}
int32_t recolo_mac_surface_app_version(uint8_t *bytes, size_t capacity) {
    (void)bytes; (void)capacity; return 0;
}

#if !RECOLO_LINUX_GUI
int32_t recolo_mac_surface_desktop_init(uint32_t tick) { (void)tick; return 0; }
void recolo_mac_surface_prepare(uint64_t revision, const uint8_t *body, size_t n) {
    (void)revision; (void)body; (void)n;
}
int32_t recolo_mac_surface_take_frame(uint64_t *m, size_t n) { (void)m; (void)n; return 0; }
int32_t recolo_mac_surface_choose(uint32_t p, const char *s, const char *d, uint8_t *v, size_t n) {
    (void)p; (void)s; (void)d; (void)v; (void)n;
    return RECOLO_PLAT_ERR_UNSUPPORTED;
}
#else

#include <gtk/gtk.h>
#include <gst/gst.h>
#include <fontconfig/fontconfig.h>
#include <fcntl.h>
#include <math.h>
#include <sys/stat.h>
#include <unistd.h>

/* Blood's optional link records, emitted only when the matching headers exist. */
#define RL_LINK(name, lib) static const char name[] __attribute__((used,section(".blood.deplibs"),aligned(1))) = lib
RL_LINK(gtk_dep, "gtk-3");
RL_LINK(gdk_dep, "gdk-3");
RL_LINK(pix_dep, "gdk_pixbuf-2.0");
RL_LINK(glib_dep, "glib-2.0");
RL_LINK(gio_dep, "gio-2.0");
RL_LINK(gobject_dep, "gobject-2.0");
RL_LINK(pangocairo_dep, "pangocairo-1.0");
RL_LINK(pango_dep, "pango-1.0");
RL_LINK(cairo_dep, "cairo");
RL_LINK(gst_dep, "gstreamer-1.0");
RL_LINK(xml_dep, "xml2");
RL_LINK(fc_dep, "fontconfig");

/* Linked by ui. A standalone platform test has no GPU host. */
extern uint64_t blood_linux_post_event(uint64_t, uint64_t, uint64_t, int64_t, int64_t) __attribute__((weak));
extern uint64_t blood_linux_image(uint64_t, uint64_t, const uint8_t *, uint64_t, uint64_t, uint64_t) __attribute__((weak));
extern uint64_t blood_linux_image_release(uint64_t, uint64_t) __attribute__((weak));

static bool interactive;
static uint32_t tick_event;
bool rl_live(void) { return interactive; }

int32_t recolo_mac_surface_desktop_init(uint32_t tick) {
    if (!blood_linux_image || !blood_linux_post_event || !tick) return 0;
    tick_event = tick;
    if (!interactive) {
        /* Blood's Linux host takes one primary face and one Latin fallback.
         * Prefer a CJK-capable family before its very first measure and paint.
         * This changes the in-memory Fontconfig instance of this process only. */
        static const FcChar8 config[] =
            "<fontconfig><match target=\"pattern\">"
            "<test name=\"family\" qual=\"any\"><string>sans-serif</string></test>"
            "<edit name=\"family\" mode=\"prepend_first\" binding=\"strong\">"
            "<string>Noto Sans CJK SC</string><string>Source Han Sans SC</string></edit>"
            "</match><match target=\"pattern\">"
            "<test name=\"family\" qual=\"any\"><string>serif</string></test>"
            "<edit name=\"family\" mode=\"prepend_first\" binding=\"strong\">"
            "<string>Noto Serif CJK SC</string><string>Source Han Serif SC</string>"
            "<string>Source Serif 4</string><string>Noto Serif</string></edit>"
            "</match></fontconfig>";
        FcConfig *fc = FcConfigGetCurrent();
        if (fc) FcConfigParseAndLoadFromMemory(fc, config, FcTrue);
        interactive = true;
    }
    return 1;
}

/* Open an ordinary file below media without following a symlink, including a
 * substituted directory at any level. The open descriptor pins the bytes. */
int rl_open_media(const char *vault, const char *relative, size_t n) {
    if (!vault || !*vault || !relative || n <= 6 || n > 4095 || memcmp(relative, "media/", 6)
        || memchr(relative, 0, n) || memchr(relative, '\\', n)) return -1;
    int dir = open(vault, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (dir < 0) return -1;
    char path[4096];
    memcpy(path, relative, n);
    path[n] = 0;
    char *p = path;
    while (p) {
        char *part = strsep(&p, "/");
        if (!*part || !strcmp(part, ".") || !strcmp(part, "..")) { close(dir); return -1; }
        int fd = openat(dir, part, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | (p ? O_DIRECTORY : O_NONBLOCK));
        close(dir);
        if (fd < 0) return -1;
        dir = fd;
    }
    struct stat st;
    if (fstat(dir, &st) || !S_ISREG(st.st_mode)) { close(dir); return -1; }
    return dir;
}

typedef struct {
    char *html, *alternate, *vault;
    unsigned width;
    bool dark;
    uint64_t revision, window, generation;
} CardSource;

typedef struct {
    uint64_t texture;
    unsigned width, height, warnings;
    bool valid;
} Face;

static CardSource source;
static GMutex gate;
static GCond changed;
static GThread *composer;
static bool pending[2], stopping, swapped;
static RlPixels *finished[2];
/* UI-thread-only GPU handles. Slot 0 always describes the requested side.
 * Slot 1 is never displayed speculatively. */
static Face faces[2];

static void pixels_free(RlPixels *p) {
    if (p) { g_free(p->rgba); g_free(p); }
}

static gpointer compose(gpointer data) {
    (void)data;
    g_mutex_lock(&gate);
    for (;;) {
        while (!pending[0] && !pending[1] && !stopping) g_cond_wait(&changed, &gate);
        if (stopping) break;
        /* Always finish the requested document first. An optional preview
         * must never delay dispatch of the current side to the UI thread. */
        unsigned side = pending[0] ? 0 : 1;
        CardSource job = source;
        job.html = g_strdup(side ? source.alternate : source.html);
        job.vault = g_strdup(source.vault);
        pending[side] = false;
        g_mutex_unlock(&gate);

        RlPixels *p = rl_render(job.vault, job.html, job.width, job.dark);
        g_free(job.vault);
        g_mutex_lock(&gate);
        bool current = !stopping && job.generation == source.generation &&
                       !g_strcmp0(job.html, side ? source.alternate : source.html);
        g_free(job.html);
        if (!current) {
            pixels_free(p);
            continue;
        }
        pixels_free(finished[side]);
        finished[side] = p;
        g_mutex_unlock(&gate);
        blood_linux_post_event(job.window, tick_event, 0, 0, 0);
        g_mutex_lock(&gate);
    }
    g_mutex_unlock(&gate);
    rl_formula_clear();
    rl_card_clear_cache();
    return NULL;
}

static void invalidate_locked(void) {
    source.generation++;
    swapped = false;
    for (unsigned i = 0; i < 2; i++) {
        pending[i] = false;
        g_clear_pointer(&finished[i], pixels_free);
    }
}

/* A resize, edit or new card supersedes all queued work. */
static void submit_locked(void) {
    invalidate_locked();
    faces[0].valid = faces[1].valid = false;
    pending[0] = source.window && source.width && source.html && source.vault;
    if (!pending[0]) return;
    pending[1] = source.alternate != NULL;
    if (!composer) composer = g_thread_new("recolo-card", compose, NULL);
    g_cond_signal(&changed);
}

void rl_place(uint64_t handle, float width, const char *vault) {
    unsigned w = (unsigned)CLAMP(floorf(width), 1, 4096);
    uint64_t old_window = 0;
    uint64_t old_textures[2] = {0, 0};
    g_mutex_lock(&gate);
    if (source.window != handle || source.width != w || g_strcmp0(source.vault, vault)) {
        if (source.window != handle) {
            old_window = source.window;
            for (unsigned i = 0; i < 2; i++) old_textures[i] = faces[i].texture;
            memset(faces, 0, sizeof faces);
        }
        if (source.vault && g_strcmp0(source.vault, vault)) {
            g_clear_pointer(&source.html, g_free);
            g_clear_pointer(&source.alternate, g_free);
            source.revision = 0;
        }
        source.window = handle;
        source.width = w;
        g_free(source.vault);
        source.vault = g_strdup(vault);
        submit_locked();
    }
    g_mutex_unlock(&gate);
    if (old_window && blood_linux_image_release) {
        for (unsigned i = 0; i < 2; i++) {
            if (old_textures[i]) blood_linux_image_release(old_window, old_textures[i]);
        }
    }
}

int32_t rl_document(uint64_t revision, const uint8_t *body, size_t n, bool night) {
    if (n > 8 * 1024 * 1024 || (n && (!body || memchr(body, 0, n)))) return RECOLO_PLAT_ERR_INVALID_ARG;
    char *markup = n ? g_strndup((const char *)body, n) : g_strdup("");
    g_mutex_lock(&gate);
    if (source.revision == revision && source.dark == night && !g_strcmp0(markup, source.html)) {
        g_free(markup);
    } else if (source.dark == night && faces[0].valid && faces[1].valid && !g_strcmp0(markup, source.alternate)) {
        invalidate_locked();
        Face old = faces[0];
        faces[0] = faces[1];
        faces[1] = old;
        g_free(source.alternate);
        source.alternate = source.html;
        source.html = markup;
        source.revision = revision;
        swapped = true;
    } else {
        g_clear_pointer(&source.alternate, g_free);
        g_free(source.html);
        source.html = markup;
        source.revision = revision;
        source.dark = night;
        submit_locked();
    }
    g_mutex_unlock(&gate);
    return RECOLO_PLAT_OK;
}

/* Only accept an alternate for the exact active revision. The desktop
 * excludes typed comparisons, editor previews and external media. */
void recolo_mac_surface_prepare(uint64_t revision, const uint8_t *body, size_t n) {
    if (!interactive) return;
    g_mutex_lock(&gate);
    if (source.revision == revision && source.html) {
        char *next = n && n <= 131072 && body && !memchr(body, 0, n) ?
                     g_strndup((const char *)body, n) : NULL;
        if (!g_strcmp0(source.alternate, next)) {
            g_free(next);
        } else {
            g_free(source.alternate);
            source.alternate = next;
            g_clear_pointer(&finished[1], pixels_free);
            faces[1].valid = false;
            pending[1] = next && source.window && source.width && source.vault;
            if (pending[1]) g_cond_signal(&changed);
        }
    }
    g_mutex_unlock(&gate);
}

static void upload(uint64_t win, unsigned side, RlPixels *p) {
    uint64_t id = (win && p->rgba) ? blood_linux_image(win, faces[side].texture, p->rgba,
                                     (uint64_t)p->width * p->height * 4, p->width, p->height) : 0;
    faces[side].valid = false;
    if (id) faces[side] = (Face){id, p->width, p->height, p->warnings, true};
    pixels_free(p);
}

int32_t recolo_mac_surface_take_frame(uint64_t *meta, size_t n) {
    if (!interactive || !meta || n < 5) return 0;
    g_mutex_lock(&gate);
    RlPixels *p = finished[0], *other = finished[1];
    finished[0] = finished[1] = NULL;
    uint64_t rev = source.revision;
    uint64_t win = source.window;
    bool did_change = p || other || swapped;
    swapped = false;
    g_mutex_unlock(&gate);
    if (!did_change) return 0;
    if (p) upload(win, 0, p);
    if (other) upload(win, 1, other);
    meta[0] = rev;
    for (unsigned i = 0; i < (n >= 9 ? 2u : 1u); i++) {
        const Face *f = &faces[i];
        meta[i*4+1] = f->valid ? f->width : 0;
        meta[i*4+2] = f->valid ? f->height : 0;
        meta[i*4+3] = f->valid ? f->texture : 0;
        meta[i*4+4] = f->valid ? f->warnings : 0;
    }
    return faces[0].valid ? 1 : RECOLO_PLAT_ERR_INTERNAL;
}

void rl_dispose(void) {
    g_mutex_lock(&gate);
    stopping = true;
    g_cond_signal(&changed);
    g_mutex_unlock(&gate);
    if (composer) g_thread_join(composer);
    composer = NULL;
    for (unsigned i = 0; i < 2; i++) {
        if (faces[i].texture && blood_linux_image_release) blood_linux_image_release(source.window, faces[i].texture);
        g_clear_pointer(&finished[i], pixels_free);
        pending[i] = false;
    }
    memset(faces, 0, sizeof faces);
    g_free(source.html);
    g_free(source.alternate);
    g_free(source.vault);
    source = (CardSource){0};
    swapped = stopping = false;
    rl_stop();
}

/* Fixed pipeline. No paths, URI handlers or user text enter the pipeline description. */
static GstElement *player;
static int player_fd = -1;
static int32_t audio_state;
static float pending_speed = 1;

// Wake the desktop promptly after preroll. The message stays on the bus so
// that all state changes and error handling still run on the UI thread.
static GstBusSyncReply audio_wake(GstBus *bus, GstMessage *msg, gpointer data) {
    (void)bus;
    if (GST_MESSAGE_TYPE(msg) & (GST_MESSAGE_ASYNC_DONE | GST_MESSAGE_ERROR | GST_MESSAGE_EOS))
        blood_linux_post_event((uintptr_t)data, tick_event, 0, 0, 0);
    return GST_BUS_PASS;
}

static bool start_at_speed(void) {
    float rate = pending_speed;
    pending_speed = 1.0f;
    return gst_element_seek(player, rate, GST_FORMAT_TIME, GST_SEEK_FLAG_FLUSH,
                            GST_SEEK_TYPE_SET, 0, GST_SEEK_TYPE_NONE, -1)
        && gst_element_set_state(player, GST_STATE_PLAYING) != GST_STATE_CHANGE_FAILURE;
}

void rl_stop(void) {
    if (player) {
        gst_element_set_state(player, GST_STATE_NULL);
        gst_object_unref(player);
        player = NULL;
    }
    if (player_fd >= 0) close(player_fd);
    player_fd = -1;
    pending_speed = 1.0f;
    audio_state = RECOLO_AUDIO_IDLE;
}
int32_t rl_play(const char *vault, const uint8_t *path, size_t length, float rate) {
    rl_stop();
    audio_state = RECOLO_AUDIO_FAILED;
    if (!gst_init_check(NULL, NULL, NULL)) return RECOLO_PLAT_ERR_UNSUPPORTED;
    player_fd = rl_open_media(vault, (const char *)path, length);
    if (player_fd < 0) return RECOLO_PLAT_ERR_IO;
    GError *err = NULL;
    // Ogg/Opus needs pull-mode seeking. A bare fdsrc may accept a rate
    // request but play at normal speed. filesrc reopens only our pinned
    // descriptor, never a mutable filename from a card.
    player = gst_parse_launch("filesrc name=src ! decodebin caps=audio/x-raw ! audioconvert ! audioresample ! scaletempo ! "
#ifdef RECOLO_TEST_SILENT
                              "fakesink name=observer sync=true signal-handoffs=true",
#else
                              "autoaudiosink",
#endif
                              &err);
    if (!player || err) {
        g_clear_error(&err);
        rl_stop();
        audio_state = RECOLO_AUDIO_FAILED;
        return RECOLO_PLAT_ERR_UNSUPPORTED;
    }
#ifdef RECOLO_TEST_SILENT
    // Observe rendered buffers in the host fixture, after time stretching and sync.
    extern void rl_test_handoff(GstElement *, GstBuffer *, GstPad *, gpointer);
    GstElement *sink = gst_bin_get_by_name(GST_BIN(player), "observer");
    g_signal_connect(sink, "handoff", G_CALLBACK(rl_test_handoff), NULL);
    gst_object_unref(sink);
#endif
    GstElement *input = gst_bin_get_by_name(GST_BIN(player), "src");
    char *anchored = g_strdup_printf("/proc/self/fd/%d", player_fd);
    g_object_set(input, "location", anchored, NULL);
    g_free(anchored);
    gst_object_unref(input);
    uint64_t wake_win = 0;
    g_mutex_lock(&gate);
    wake_win = source.window;
    g_mutex_unlock(&gate);
    if (wake_win && blood_linux_post_event) {
        GstBus *bus = gst_element_get_bus(player);
        gst_bus_set_sync_handler(bus, audio_wake, (gpointer)(uintptr_t)wake_win, NULL);
        gst_object_unref(bus);
    }
    // Do not play a normal-speed prefix then restart at time zero on the next
    // UI poll. Seek only after preroll, while the sink is still paused.
    pending_speed = rate;
    GstStateChangeReturn result = gst_element_set_state(player,
        rate == 1.0f ? GST_STATE_PLAYING : GST_STATE_PAUSED);
    if (result == GST_STATE_CHANGE_FAILURE ||
        (result != GST_STATE_CHANGE_ASYNC && rate != 1.0f && !start_at_speed())) {
        rl_stop();
        audio_state = RECOLO_AUDIO_FAILED;
        return RECOLO_PLAT_ERR_IO;
    }
    audio_state = RECOLO_AUDIO_PLAYING;
    return RECOLO_PLAT_OK;
}
int32_t rl_audio_state(void) {
    if (!player) return audio_state;
    GstBus *bus = gst_element_get_bus(player);
    GstMessage *msg;
    while ((msg = gst_bus_pop_filtered(bus, GST_MESSAGE_ERROR | GST_MESSAGE_EOS | GST_MESSAGE_ASYNC_DONE))) {
        GstMessageType type = GST_MESSAGE_TYPE(msg);
        gst_message_unref(msg);
        if (type == GST_MESSAGE_ASYNC_DONE) {
            if (pending_speed != 1.0f && !start_at_speed()) {
                rl_stop();
                audio_state = RECOLO_AUDIO_FAILED;
                break;
            }
            continue;
        }
        rl_stop();
        if (type == GST_MESSAGE_ERROR) audio_state = RECOLO_AUDIO_FAILED;
        break;
    }
    gst_object_unref(bus);
    return audio_state;
}

int32_t recolo_mac_surface_choose(uint32_t purpose, const char *start, const char *suggested,
                                  uint8_t *path, size_t capacity) {
    if (!interactive) return RECOLO_PLAT_ERR_UNSUPPORTED;
    if (!path || !capacity || purpose > 7) return RECOLO_PLAT_ERR_INVALID_ARG;
    if (!gtk_init_check(NULL, NULL)) return RECOLO_PLAT_ERR_UNSUPPORTED;
    static const char *const en[] = {"Back up here", "Choose a backup", "Restore here", "Open a vault",
                                     "Import local GGUF", "Export here", "Import Anki package", "Export Anki package"};
    static const char *const cn[] = {"选择备份位置", "选择备份文件夹", "选择恢复位置", "打开学习库",
                                     "导入本地 GGUF", "选择导出位置", "导入 Anki 牌组", "导出 Anki 牌组"};
    bool save = purpose == 7;
    bool folder = purpose < 4 || purpose == 5;
    GtkFileChooserAction action = save ? GTK_FILE_CHOOSER_ACTION_SAVE :
                                  folder ? GTK_FILE_CHOOSER_ACTION_SELECT_FOLDER : GTK_FILE_CHOOSER_ACTION_OPEN;
    GtkFileChooserNative *dlg = gtk_file_chooser_native_new((zh ? cn : en)[purpose], NULL, action,
        save ? (zh ? "保存" : "Save") : (zh ? "选择" : "Choose"), zh ? "取消" : "Cancel");
    GtkFileChooser *chooser = GTK_FILE_CHOOSER(dlg);
    gtk_file_chooser_set_local_only(chooser, TRUE);
    if (start && *start) gtk_file_chooser_set_current_folder(chooser, start);
    if (save && suggested && *suggested) gtk_file_chooser_set_current_name(chooser, suggested);
    if (save) gtk_file_chooser_set_do_overwrite_confirmation(chooser, TRUE);
    if (!folder) {
        GtkFileFilter *filter = gtk_file_filter_new();
        if (purpose == 4) {
            gtk_file_filter_set_name(filter, "GGUF");
            gtk_file_filter_add_pattern(filter, "*.[Gg][Gg][Uu][Ff]");
        } else {
            gtk_file_filter_set_name(filter, "Anki");
            gtk_file_filter_add_pattern(filter, "*.[Aa][Pp][Kk][Gg]");
            gtk_file_filter_add_pattern(filter, "*.[Cc][Oo][Ll][Pp][Kk][Gg]");
        }
        gtk_file_chooser_add_filter(chooser, filter);
    }
    int32_t result = 0;
    if (gtk_native_dialog_run(GTK_NATIVE_DIALOG(dlg)) == GTK_RESPONSE_ACCEPT) {
        char *name = gtk_file_chooser_get_filename(chooser);
        size_t len = name ? strlen(name) : 0;
        if (!len || len > capacity || !g_utf8_validate(name, len, NULL)) result = RECOLO_PLAT_ERR_IO;
        else { memcpy(path, name, len); result = (int32_t)len; }
        g_free(name);
    }
    g_object_unref(dlg);
    while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
    return result;
}
#endif
