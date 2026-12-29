#define _GNU_SOURCE
#include "linux_host.h"
#if RECOLO_LINUX_GUI
#include <gdk/gdk.h>
#include <libxml/HTMLparser.h>
#include <pango/pangocairo.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

/* The domain already chose the face and sanitized its HTML. Convert that
 * document only. Never consult raw fields, evaluate tags, or fetch URLs. */

enum { MISSING_IMAGE = 1, PLAIN_FORMULA = 2, TOO_LONG = 4 };

#define RL_MAX_TEXT_BYTES   131072u
#define RL_MAX_CONTENT_W    660u
#define RL_MAX_IMAGES       16u
#define RL_MAX_FORMULAE     32u
#define RL_MAX_TABLE_COLS   12u
#define RL_MAX_TABLE_ROWS   64u
#define RL_IMG_CACHE_MAX    16u

typedef struct { double r, g, b; } Rgb;

typedef struct {
    Rgb bg, ink, muted, border, surface_tint, code_bg;
    Rgb accent, accent_soft;
    Rgb ok, ok_soft;
    Rgb info, info_soft;
    Rgb warn, warn_soft;
    Rgb danger, danger_soft;
    Rgb missed_bg;
} Theme;

/* Canonical Unified Design Tokens (synced with pkg/ui/styles.blood and mac/surface_mac.m). */
static Theme card_theme(bool night) {
    if (night) {
        return (Theme){
            .bg           = { 0x27 / 255.0, 0x27 / 255.0, 0x25 / 255.0 },
            .ink          = { 0xf3 / 255.0, 0xf1 / 255.0, 0xec / 255.0 },
            .muted        = { 0xa4 / 255.0, 0xa0 / 255.0, 0x96 / 255.0 },
            .border       = { 0x38 / 255.0, 0x37 / 255.0, 0x33 / 255.0 },
            .surface_tint = { 0x1f / 255.0, 0x1f / 255.0, 0x1d / 255.0 },
            .code_bg      = { 0x1e / 255.0, 0x1e / 255.0, 0x1c / 255.0 },
            .accent       = { 0xe0 / 255.0, 0x75 / 255.0, 0x50 / 255.0 },
            .accent_soft  = { 0x3b / 255.0, 0x26 / 255.0, 0x1f / 255.0 },
            .ok           = { 0x4f / 255.0, 0xba / 255.0, 0x7f / 255.0 },
            .ok_soft      = { 0x1d / 255.0, 0x33 / 255.0, 0x27 / 255.0 },
            .info         = { 0x6a / 255.0, 0xa6 / 255.0, 0xd6 / 255.0 },
            .info_soft    = { 0x1f / 255.0, 0x2e / 255.0, 0x3b / 255.0 },
            .warn         = { 0xe2 / 255.0, 0x9a / 255.0, 0x47 / 255.0 },
            .warn_soft    = { 0x36 / 255.0, 0x29 / 255.0, 0x1a / 255.0 },
            .danger       = { 0xe5 / 255.0, 0x6b / 255.0, 0x5e / 255.0 },
            .danger_soft  = { 0x3a / 255.0, 0x21 / 255.0, 0x1f / 255.0 },
            .missed_bg    = { 0x32 / 255.0, 0x31 / 255.0, 0x2d / 255.0 },
        };
    }
    return (Theme){
        .bg           = { 1.0,          1.0,          1.0          },
        .ink          = { 0x1f / 255.0, 0x1e / 255.0, 0x1c / 255.0 },
        .muted        = { 0x65 / 255.0, 0x62 / 255.0, 0x5b / 255.0 },
        .border       = { 0xdf / 255.0, 0xdd / 255.0, 0xd6 / 255.0 },
        .surface_tint = { 0xf4 / 255.0, 0xf3 / 255.0, 0xef / 255.0 },
        .code_bg      = { 0xf2 / 255.0, 0xf0 / 255.0, 0xea / 255.0 },
        .accent       = { 0xa6 / 255.0, 0x3d / 255.0, 0x1c / 255.0 },
        .accent_soft  = { 0xfa / 255.0, 0xec / 255.0, 0xe6 / 255.0 },
        .ok           = { 0x1f / 255.0, 0x7a / 255.0, 0x4c / 255.0 },
        .ok_soft      = { 0xe6 / 255.0, 0xf4 / 255.0, 0xec / 255.0 },
        .info         = { 0x2c / 255.0, 0x66 / 255.0, 0x93 / 255.0 },
        .info_soft    = { 0xe8 / 255.0, 0xf1 / 255.0, 0xf8 / 255.0 },
        .warn         = { 0xb5 / 255.0, 0x65 / 255.0, 0x1d / 255.0 },
        .warn_soft    = { 0xfb / 255.0, 0xf0 / 255.0, 0xe2 / 255.0 },
        .danger       = { 0xc4 / 255.0, 0x3c / 255.0, 0x2d / 255.0 },
        .danger_soft  = { 0xfc / 255.0, 0xea / 255.0, 0xe8 / 255.0 },
        .missed_bg    = { 0xf2 / 255.0, 0xf0 / 255.0, 0xea / 255.0 },
    };
}

static PangoAttribute *fg_attr(Rgb c) {
    return pango_attr_foreground_new(
        (guint16)CLAMP((int)lround(c.r * 65535.0), 0, 65535),
        (guint16)CLAMP((int)lround(c.g * 65535.0), 0, 65535),
        (guint16)CLAMP((int)lround(c.b * 65535.0), 0, 65535));
}

/* Composer-thread reused Pango context (explicit grayscale AA avoids subpixel
 * channel overflow & neon color fringing on transparent ARGB32 surfaces). */
static PangoContext *g_pango_ctx = NULL;

typedef struct ImgCacheEntry {
    char *key;
    GdkPixbuf *pix;
    struct ImgCacheEntry *prev;
    struct ImgCacheEntry *next;
} ImgCacheEntry;

static GHashTable *g_img_cache = NULL;
static ImgCacheEntry *g_img_head = NULL;
static ImgCacheEntry *g_img_tail = NULL;

static void img_lru_unlink(ImgCacheEntry *e) {
    if (e->prev) e->prev->next = e->next;
    else g_img_head = e->next;
    if (e->next) e->next->prev = e->prev;
    else g_img_tail = e->prev;
    e->prev = e->next = NULL;
}

static void img_lru_push_front(ImgCacheEntry *e) {
    e->prev = NULL;
    e->next = g_img_head;
    if (g_img_head) g_img_head->prev = e;
    else g_img_tail = e;
    g_img_head = e;
}

static void img_entry_free(gpointer p) {
    ImgCacheEntry *e = p;
    if (!e) return;
    g_free(e->key);
    if (e->pix) g_object_unref(e->pix);
    g_free(e);
}

void rl_card_clear_cache(void) {
    g_clear_pointer(&g_img_cache, g_hash_table_unref);
    g_img_head = g_img_tail = NULL;
    g_clear_object(&g_pango_ctx);
}

/* 256-entry inverse-alpha LUT for fast, overflow-free ARGB32 -> straight RGBA8 conversion. */
static uint16_t g_inv_alpha[256];
static bool g_inv_ready = false;

static void ensure_inv_alpha(void) {
    if (g_inv_ready) return;
    g_inv_alpha[0] = 0;
    for (unsigned a = 1; a < 256; ++a) {
        g_inv_alpha[a] = (uint16_t)((255u * 256u + a / 2u) / a);
    }
    g_inv_ready = true;
}

static void rounded_rect(cairo_t *cr, double x, double y, double w, double h, double r) {
    double rad = fmin(r, fmin(w * 0.5, h * 0.5));
    if (rad <= 0.1) {
        cairo_rectangle(cr, x, y, w, h);
        return;
    }
    cairo_new_sub_path(cr);
    cairo_arc(cr, x + w - rad, y + rad, rad, -M_PI * 0.5, 0.0);
    cairo_arc(cr, x + w - rad, y + h - rad, rad, 0.0, M_PI * 0.5);
    cairo_arc(cr, x + rad, y + h - rad, rad, M_PI * 0.5, M_PI);
    cairo_arc(cr, x + rad, y + rad, rad, M_PI, M_PI * 1.5);
    cairo_close_path(cr);
}

typedef enum {
    PILL_NONE = 0,
    PILL_CLOZE_ACTIVE,
    PILL_CLOZE_REVEAL,
    PILL_CLOZE_PREVIEW,
    PILL_TYPE_GOOD,
    PILL_TYPE_BAD,
    PILL_TYPE_MISSED,
    PILL_CODE,
    PILL_MARK,
} PillKind;

typedef struct {
    unsigned start;
    unsigned end;
    PillKind kind;
} Pill;

typedef enum {
    BLK_PARAGRAPH = 0,
    BLK_HEADING,
    BLK_HR,
    BLK_CODE,
    BLK_QUOTE,
    BLK_LIST_ITEM,
    BLK_HINT,
    BLK_TYPE_DIFF,
    BLK_IMAGE,
    BLK_MATH_DISPLAY,
    BLK_TABLE,
} BlockKind;

typedef struct {
    GString *text;
    PangoAttrList *attrs;
    GArray *pills;
} RichSpan;

typedef struct {
    RichSpan span;
    bool header;
} TableCell;

typedef struct {
    GPtrArray *cells;
} TableRow;

typedef struct {
    BlockKind kind;
    unsigned heading_level;
    unsigned list_depth;
    bool is_answer_hr;
    char *list_marker;
    RichSpan span;
    GdkPixbuf *image;
    GPtrArray *rows;
    /* Layout measurements */
    PangoLayout *layout;
    int measured_h;
    int content_h;
    int margin_top;
    int margin_bottom;
    int table_w;
    unsigned table_cols;
    int *col_widths;
    int *row_heights;
    GPtrArray *cell_layouts;
} Block;

typedef struct {
    bool is_ol;
    unsigned counter;
} ListFrame;

typedef struct {
    const char *vault;
    Theme th;
    GPtrArray *blocks;
    Block *open_para;
    unsigned col_w;
    unsigned total_text;
    unsigned images;
    unsigned uncached_formulae;
    unsigned total_formulae;
    unsigned warnings;
    bool night;
    gint64 deadline;
    ListFrame lists[8];
    unsigned list_depth;
} Document;

static void rich_span_init(RichSpan *s) {
    s->text = g_string_new(NULL);
    s->attrs = pango_attr_list_new();
    s->pills = g_array_new(FALSE, FALSE, sizeof(Pill));
}

static void rich_span_clear(RichSpan *s) {
    if (s->text) g_string_free(s->text, TRUE);
    if (s->attrs) pango_attr_list_unref(s->attrs);
    if (s->pills) g_array_free(s->pills, TRUE);
    s->text = NULL;
    s->attrs = NULL;
    s->pills = NULL;
}

static void rich_span_trim_trailing(RichSpan *s) {
    if (!s->text) return;
    while (s->text->len && g_ascii_isspace(s->text->str[s->text->len - 1])) {
        g_string_truncate(s->text, s->text->len - 1);
    }
    for (guint i = 0; i < s->pills->len; ++i) {
        Pill *p = &g_array_index(s->pills, Pill, i);
        if (p->end > s->text->len) p->end = (unsigned)s->text->len;
    }
}

static void table_cell_free(gpointer p) {
    TableCell *c = p;
    if (!c) return;
    rich_span_clear(&c->span);
    g_free(c);
}

static void table_row_free(gpointer p) {
    TableRow *r = p;
    if (!r) return;
    if (r->cells) g_ptr_array_unref(r->cells);
    g_free(r);
}

static void block_free(gpointer p) {
    Block *b = p;
    if (!b) return;
    g_free(b->list_marker);
    rich_span_clear(&b->span);
    if (b->image) g_object_unref(b->image);
    if (b->rows) g_ptr_array_unref(b->rows);
    if (b->layout) g_object_unref(b->layout);
    if (b->cell_layouts) g_ptr_array_unref(b->cell_layouts);
    g_free(b->col_widths);
    g_free(b->row_heights);
    g_free(b);
}

static Block *block_new(BlockKind kind) {
    Block *b = g_new0(Block, 1);
    b->kind = kind;
    if (kind != BLK_HR && kind != BLK_IMAGE && kind != BLK_MATH_DISPLAY && kind != BLK_TABLE) {
        rich_span_init(&b->span);
    }
    return b;
}

static void flush_open_para(Document *d) {
    if (!d->open_para) return;
    rich_span_trim_trailing(&d->open_para->span);
    if (d->open_para->span.text->len > 0) {
        g_ptr_array_add(d->blocks, d->open_para);
    } else {
        block_free(d->open_para);
    }
    d->open_para = NULL;
}

static RichSpan *ensure_open_para(Document *d) {
    if (!d->open_para) d->open_para = block_new(BLK_PARAGRAPH);
    return &d->open_para->span;
}

static void span_break_line(RichSpan *s) {
    size_t n = s->text->len;
    if (n && s->text->str[n - 1] != '\n') g_string_append_c(s->text, '\n');
}

static void span_attr(RichSpan *s, unsigned from, PangoAttribute *a) {
    a->start_index = from;
    a->end_index = (unsigned)s->text->len;
    pango_attr_list_insert(s->attrs, a);
}

static void span_pill(RichSpan *s, unsigned from, PillKind kind) {
    if (kind == PILL_NONE || s->text->len <= from) return;
    Pill p = { .start = from, .end = (unsigned)s->text->len, .kind = kind };
    g_array_append_val(s->pills, p);
}

static gpointer clone_image(gconstpointer img) { return g_object_ref((void *)img); }

static void draw_shape(cairo_t *cr, PangoAttrShape *shape, gboolean path, gpointer arg) {
    (void)arg;
    if (path || !shape->data) return;
    double x, y;
    cairo_get_current_point(cr, &x, &y);
    double dx = round(x);
    double dy = round(y + (double)shape->ink_rect.y / PANGO_SCALE);
    cairo_save(cr);
    gdk_cairo_set_source_pixbuf(cr, shape->data, dx, dy);
    cairo_paint(cr);
    cairo_restore(cr);
}

static void span_inline_pixbuf(Document *d, RichSpan *s, GdkPixbuf *img, bool inline_math) {
    unsigned start = (unsigned)s->text->len;
    g_string_append(s->text, "\xef\xbf\xbc");
    d->total_text += 3;
    int w = gdk_pixbuf_get_width(img);
    int h = gdk_pixbuf_get_height(img);
    int ascent = inline_math ? MAX(1, h - 4) : h;
    PangoRectangle rect = { 0, -ascent * PANGO_SCALE, w * PANGO_SCALE, h * PANGO_SCALE };
    span_attr(s, start, pango_attr_shape_new_with_data(&rect, &rect, img, clone_image, g_object_unref));
}

static void clamp_image(GdkPixbufLoader *loader, int w, int h, gpointer arg) {
    int max_w = GPOINTER_TO_INT(arg);
    double k = fmin(1.0, fmin((double)max_w / (double)MAX(w, 1), 480.0 / (double)MAX(h, 1)));
    gdk_pixbuf_loader_set_size(loader, MAX(1, (int)(w * k)), MAX(1, (int)(h * k)));
}

static GdkPixbuf *open_image(const Document *d, const char *src, unsigned max_w) {
    if (!src || !g_str_has_prefix(src, "recolo-asset://media/")) return NULL;
    const char *rel = src + strlen("recolo-asset://");
    int fd = rl_open_media(d->vault, rel, strlen(rel));
    if (fd < 0) return NULL;
    struct stat st;
    if (fstat(fd, &st) || st.st_size < 12 || st.st_size > 64 * 1024 * 1024) {
        close(fd);
        return NULL;
    }

    char *cache_key = g_strdup_printf("%s|%s|%lld|%ld|%lld|%u",
        d->vault, rel, (long long)st.st_mtim.tv_sec, (long)st.st_mtim.tv_nsec,
        (long long)st.st_size, max_w);
    if (g_img_cache) {
        ImgCacheEntry *hit = g_hash_table_lookup(g_img_cache, cache_key);
        if (hit) {
            close(fd);
            g_free(cache_key);
            if (hit != g_img_head) {
                img_lru_unlink(hit);
                img_lru_push_front(hit);
            }
            return g_object_ref(hit->pix);
        }
    }

    unsigned char bytes[16384];
    ssize_t n = read(fd, bytes, sizeof bytes);
    if (n < 12) {
        close(fd);
        g_free(cache_key);
        return NULL;
    }
    /* Only decode passive raster formats. SVG is accepted only from the
     * application-owned equation renderer, never from an imported note. */
    const char *format = !memcmp(bytes, "\211PNG\r\n\032\n", 8) ? "png" :
                         !memcmp(bytes, "\377\330\377", 3) ? "jpeg" :
                         !memcmp(bytes, "GIF8", 4) ? "gif" :
                         !memcmp(bytes, "RIFF", 4) && !memcmp(bytes + 8, "WEBP", 4) ? "webp" : NULL;
    GdkPixbufLoader *loader = format ? gdk_pixbuf_loader_new_with_type(format, NULL) : NULL;
    if (!loader) {
        close(fd);
        g_free(cache_key);
        return NULL;
    }
    g_signal_connect(loader, "size-prepared", G_CALLBACK(clamp_image), GINT_TO_POINTER((int)max_w));
    size_t total = 0;
    while (n > 0) {
        total += (size_t)n;
        if (total > 64 * 1024 * 1024 || !gdk_pixbuf_loader_write(loader, bytes, (gsize)n, NULL)) break;
        n = read(fd, bytes, sizeof bytes);
    }
    close(fd);
    GdkPixbuf *raw = gdk_pixbuf_loader_close(loader, NULL) && !n ? gdk_pixbuf_loader_get_pixbuf(loader) : NULL;
    GdkPixbuf *img = raw ? gdk_pixbuf_apply_embedded_orientation(raw) : NULL;
    g_object_unref(loader);

    if (img) {
        if (!g_img_cache) g_img_cache = g_hash_table_new_full(g_str_hash, g_str_equal, NULL, img_entry_free);
        if (g_hash_table_size(g_img_cache) >= RL_IMG_CACHE_MAX && g_img_tail) {
            ImgCacheEntry *victim = g_img_tail;
            img_lru_unlink(victim);
            g_hash_table_remove(g_img_cache, victim->key);
        }
        ImgCacheEntry *entry = g_new0(ImgCacheEntry, 1);
        entry->key = cache_key;
        entry->pix = g_object_ref(img);
        img_lru_push_front(entry);
        g_hash_table_insert(g_img_cache, entry->key, entry);
    } else {
        g_free(cache_key);
    }
    return img;
}

static bool has_class(const char *cls, const char *needle) {
    if (!cls || !*cls) return false;
    size_t nlen = strlen(needle);
    const char *p = cls;
    while (*p) {
        while (*p && g_ascii_isspace(*p)) p++;
        const char *start = p;
        while (*p && !g_ascii_isspace(*p)) p++;
        if ((size_t)(p - start) == nlen && memcmp(start, needle, nlen) == 0) return true;
    }
    return false;
}

static void append_text_bytes(Document *d, RichSpan *s, const char *t, bool literal) {
    if (!t || !*t) return;
    if (d->total_text >= RL_MAX_TEXT_BYTES) {
        d->warnings |= TOO_LONG;
        return;
    }
    size_t len = strlen(t);
    if (!literal && (*t == '\n' || *t == '\r') && !t[strspn(t, "\r\n\t ")]) return;
    size_t avail = RL_MAX_TEXT_BYTES - d->total_text;
    if (len > avail) {
        len = avail;
        while (len > 0 && ((unsigned char)t[len] & 0xc0u) == 0x80u) len--;
        d->warnings |= TOO_LONG;
    }
    if (literal) {
        g_string_append_len(s->text, t, (gssize)len);
        d->total_text += (unsigned)len;
    } else {
        for (size_t i = 0; i < len; i++) {
            if (g_ascii_isspace(t[i])) {
                if (s->text->len && !g_ascii_isspace(s->text->str[s->text->len - 1])) {
                    g_string_append_c(s->text, ' ');
                    d->total_text++;
                }
            } else {
                g_string_append_c(s->text, t[i]);
                d->total_text++;
            }
        }
    }
}

static GdkPixbuf *eval_formula_budgeted(Document *d, const char *latex, bool display, unsigned max_w) {
    if (d->total_formulae >= RL_MAX_FORMULAE) return NULL;
    bool cached = rl_formula_is_cached(latex, display, d->night);
    if (!cached) {
        if (d->uncached_formulae >= 16u || g_get_monotonic_time() >= d->deadline) return NULL;
        d->uncached_formulae++;
    }
    d->total_formulae++;
    return rl_formula(latex, display, d->night, max_w);
}

static void collect_inline(Document *d, RichSpan *s, xmlNodePtr node, bool literal, bool in_pre, unsigned depth);
static void collect_blocks(Document *d, xmlNodePtr node, unsigned depth);

static void collect_table_rows(Document *d, xmlNodePtr node, GPtrArray *rows, unsigned depth) {
    if (depth >= 16 || rows->len >= RL_MAX_TABLE_ROWS) return;
    for (; node; node = node->next) {
        if (node->type != XML_ELEMENT_NODE) continue;
        const char *tag = (const char *)node->name;
        if (strcmp(tag, "thead") == 0 || strcmp(tag, "tbody") == 0 || strcmp(tag, "tfoot") == 0) {
            collect_table_rows(d, node->children, rows, depth + 1);
            continue;
        }
        if (strcmp(tag, "tr") == 0) {
            if (rows->len >= RL_MAX_TABLE_ROWS) break;
            TableRow *row = g_new0(TableRow, 1);
            row->cells = g_ptr_array_new_with_free_func(table_cell_free);
            for (xmlNodePtr cell = node->children; cell; cell = cell->next) {
                if (cell->type != XML_ELEMENT_NODE) continue;
                const char *ctag = (const char *)cell->name;
                bool is_th = strcmp(ctag, "th") == 0;
                if (!is_th && strcmp(ctag, "td") != 0) continue;
                if (row->cells->len >= RL_MAX_TABLE_COLS) break;
                TableCell *tc = g_new0(TableCell, 1);
                rich_span_init(&tc->span);
                tc->header = is_th;
                collect_inline(d, &tc->span, cell->children, false, false, depth + 1);
                rich_span_trim_trailing(&tc->span);
                if (is_th && tc->span.text->len > 0) {
                    span_attr(&tc->span, 0, pango_attr_weight_new(PANGO_WEIGHT_SEMIBOLD));
                }
                g_ptr_array_add(row->cells, tc);
            }
            if (row->cells->len > 0) g_ptr_array_add(rows, row);
            else table_row_free(row);
        }
    }
}

static bool has_block_descendant(xmlNodePtr node) {
    for (xmlNodePtr c = node; c; c = c->next) {
        if (c->type != XML_ELEMENT_NODE) continue;
        const char *tag = (const char *)c->name;
        if (strcmp(tag, "p") == 0 || strcmp(tag, "div") == 0 || strcmp(tag, "hr") == 0 ||
            strcmp(tag, "pre") == 0 || strcmp(tag, "blockquote") == 0 ||
            strcmp(tag, "ul") == 0 || strcmp(tag, "ol") == 0 || strcmp(tag, "table") == 0 ||
            strcmp(tag, "details") == 0 || strcmp(tag, "section") == 0 || strcmp(tag, "article") == 0 ||
            strcmp(tag, "figure") == 0 ||
            (tag[0] == 'h' && tag[1] >= '1' && tag[1] <= '6' && !tag[2])) {
            return true;
        }
    }
    return false;
}

static void collect_inline(Document *d, RichSpan *s, xmlNodePtr node, bool literal, bool in_pre, unsigned depth) {
    if (depth >= 64) {
        d->warnings |= TOO_LONG;
        return;
    }
    for (; node; node = node->next) {
        if (d->total_text >= RL_MAX_TEXT_BYTES) {
            d->warnings |= TOO_LONG;
            return;
        }
        if (node->type == XML_TEXT_NODE) {
            append_text_bytes(d, s, (const char *)node->content, literal);
            continue;
        }
        if (node->type != XML_ELEMENT_NODE) continue;
        const char *tag = (const char *)node->name;
#define TAG(x) (strcmp(tag, x) == 0)
        if (TAG("script") || TAG("head") || TAG("style") || TAG("iframe") || TAG("object")) continue;
        if (TAG("br")) {
            g_string_append_c(s->text, '\n');
            d->total_text++;
            continue;
        }
        if (TAG("hr")) {
            span_break_line(s);
            continue;
        }
        if (TAG("img")) {
            xmlChar *src = xmlGetProp(node, BAD_CAST "src");
            GdkPixbuf *img = d->images++ < RL_MAX_IMAGES ? open_image(d, (const char *)src, d->col_w) : NULL;
            if (img) {
                span_inline_pixbuf(d, s, img, false);
            } else {
                xmlChar *alt = xmlGetProp(node, BAD_CAST "alt");
                d->warnings |= MISSING_IMAGE;
                append_text_bytes(d, s, alt && *alt ? (const char *)alt : "▧", false);
                xmlFree(alt);
            }
            xmlFree(src);
            continue;
        }
        xmlChar *latex = xmlGetProp(node, BAD_CAST "data-latex");
        if (latex) {
            xmlChar *cls = xmlGetProp(node, BAD_CAST "class");
            bool display = TAG("div") || (cls && (has_class((const char *)cls, "recolo-math-display") ||
                                                  has_class((const char *)cls, "math-display")));
            xmlFree(cls);
            GdkPixbuf *eq = eval_formula_budgeted(d, (const char *)latex, display, d->col_w);
            xmlFree(latex);
            if (eq) {
                span_inline_pixbuf(d, s, eq, !display);
                continue;
            }
            d->warnings |= PLAIN_FORMULA;
        }

        bool is_block_inner = TAG("p") || TAG("div") || TAG("li") || TAG("dt") || TAG("dd") ||
                              TAG("summary") || TAG("figcaption") ||
                              (tag[0] == 'h' && tag[1] >= '1' && tag[1] <= '6' && !tag[2]);
        if (is_block_inner && s->text->len > 0) span_break_line(s);
        if (TAG("summary")) {
            unsigned mstart = (unsigned)s->text->len;
            g_string_append(s->text, "▾ ");
            d->total_text += 4;
            span_attr(s, mstart, fg_attr(d->th.accent));
            span_attr(s, mstart, pango_attr_weight_new(PANGO_WEIGHT_SEMIBOLD));
        }

        xmlChar *cls_prop = xmlGetProp(node, BAD_CAST "class");
        const char *cls = (const char *)cls_prop;
        bool is_cloze_active = cls && (has_class(cls, "recolo-cloze-active") || has_class(cls, "cloze-active"));
        bool is_cloze_reveal = cls && (has_class(cls, "recolo-cloze-reveal") || has_class(cls, "cloze-reveal"));
        bool is_cloze_plain  = !is_cloze_active && !is_cloze_reveal && cls &&
                               (has_class(cls, "recolo-cloze") || has_class(cls, "cloze"));
        bool is_type_good    = cls && has_class(cls, "typeGood");
        bool is_type_bad     = cls && has_class(cls, "typeBad");
        bool is_type_missed  = cls && has_class(cls, "typeMissed");
        bool is_inline_code  = !in_pre && (TAG("code") || TAG("kbd"));
        bool is_cloze_pill   = is_cloze_active || is_cloze_reveal || is_cloze_plain;

        if (is_cloze_pill) {
            g_string_append(s->text, "\xe2\x80\x89");
            d->total_text += 3;
        }

        unsigned start = (unsigned)s->text->len;
        if (TAG("rt")) {
            g_string_append_c(s->text, '(');
            d->total_text++;
        }
        collect_inline(d, s, node->children, literal || TAG("pre"), in_pre || TAG("pre"), depth + 1);
        if (TAG("rt")) {
            g_string_append_c(s->text, ')');
            d->total_text++;
        }

        if (s->text->len > start) {
            if (TAG("b") || TAG("strong") || TAG("dt")) {
                span_attr(s, start, pango_attr_weight_new(PANGO_WEIGHT_SEMIBOLD));
            }
            if (TAG("summary")) {
                span_attr(s, start, pango_attr_weight_new(PANGO_WEIGHT_SEMIBOLD));
                span_attr(s, start, fg_attr(d->th.accent));
            }
            if (TAG("em") || TAG("i") || TAG("cite")) {
                span_attr(s, start, pango_attr_style_new(PANGO_STYLE_ITALIC));
            }
            if (TAG("code") || TAG("pre") || TAG("kbd") || TAG("samp") || TAG("tt")) {
                span_attr(s, start, pango_attr_family_new("monospace"));
                if (is_inline_code) {
                    span_attr(s, start, pango_attr_scale_new(0.86));
                    span_pill(s, start, PILL_CODE);
                }
            }
            if (TAG("s") || TAG("del") || TAG("strike")) {
                span_attr(s, start, pango_attr_strikethrough_new(TRUE));
            }
            if (TAG("u") || TAG("ins")) {
                span_attr(s, start, pango_attr_underline_new(PANGO_UNDERLINE_SINGLE));
            }
            if (TAG("a")) {
                span_attr(s, start, fg_attr(d->th.accent));
            }
            if (TAG("small") || TAG("figcaption")) {
                span_attr(s, start, pango_attr_scale_new(0.85));
                if (TAG("figcaption")) span_attr(s, start, fg_attr(d->th.muted));
            }
            if (TAG("mark")) {
                span_attr(s, start, fg_attr(d->th.warn));
                span_pill(s, start, PILL_MARK);
            }
            if (TAG("rt")) {
                span_attr(s, start, pango_attr_scale_new(0.62));
                span_attr(s, start, pango_attr_rise_new(6 * PANGO_SCALE));
                span_attr(s, start, fg_attr(d->th.muted));
            }
            if (TAG("sup") || TAG("sub")) {
                span_attr(s, start, pango_attr_scale_new(0.75));
                span_attr(s, start, pango_attr_rise_new((TAG("sup") ? 7 : -5) * PANGO_SCALE));
            }
            if (is_cloze_active) {
                span_attr(s, start, pango_attr_weight_new(PANGO_WEIGHT_SEMIBOLD));
                span_attr(s, start, fg_attr(d->th.info));
                span_pill(s, start, PILL_CLOZE_ACTIVE);
            } else if (is_cloze_reveal) {
                span_attr(s, start, pango_attr_weight_new(PANGO_WEIGHT_SEMIBOLD));
                span_attr(s, start, fg_attr(d->th.ok));
                span_pill(s, start, PILL_CLOZE_REVEAL);
            } else if (is_cloze_plain) {
                span_attr(s, start, pango_attr_weight_new(PANGO_WEIGHT_SEMIBOLD));
                span_attr(s, start, fg_attr(d->th.info));
                span_pill(s, start, PILL_CLOZE_PREVIEW);
            }
            if (is_type_good) {
                span_attr(s, start, pango_attr_family_new("monospace"));
                span_attr(s, start, pango_attr_weight_new(PANGO_WEIGHT_MEDIUM));
                span_attr(s, start, fg_attr(d->th.ok));
                span_pill(s, start, PILL_TYPE_GOOD);
            } else if (is_type_bad) {
                span_attr(s, start, pango_attr_family_new("monospace"));
                span_attr(s, start, pango_attr_strikethrough_new(TRUE));
                span_attr(s, start, fg_attr(d->th.danger));
                span_pill(s, start, PILL_TYPE_BAD);
            } else if (is_type_missed) {
                span_attr(s, start, pango_attr_family_new("monospace"));
                span_attr(s, start, fg_attr(d->th.muted));
                span_pill(s, start, PILL_TYPE_MISSED);
            }
        }
        if (is_cloze_pill) {
            g_string_append(s->text, "\xe2\x80\x89");
            d->total_text += 3;
        }
        if (is_block_inner && s->text->len > 0) span_break_line(s);
        xmlFree(cls_prop);
#undef TAG
    }
}

static void collect_blocks(Document *d, xmlNodePtr node, unsigned depth) {
    if (depth >= 64) {
        d->warnings |= TOO_LONG;
        return;
    }
    for (; node; node = node->next) {
        if (d->total_text >= RL_MAX_TEXT_BYTES) {
            d->warnings |= TOO_LONG;
            return;
        }
        if (node->type == XML_TEXT_NODE) {
            const char *t = (const char *)node->content;
            if (!t || !*t) continue;
            if (!d->open_para && !t[strspn(t, "\r\n\t ")]) continue;
            append_text_bytes(d, ensure_open_para(d), t, false);
            continue;
        }
        if (node->type != XML_ELEMENT_NODE) continue;
        const char *tag = (const char *)node->name;
#define TAG(x) (strcmp(tag, x) == 0)
        if (TAG("script") || TAG("head") || TAG("style") || TAG("iframe") || TAG("object")) continue;
        if (TAG("html") || TAG("body") || TAG("main") || TAG("section") || TAG("article") ||
            TAG("header") || TAG("footer") || TAG("nav") || TAG("aside") || TAG("figure") ||
            TAG("center") || TAG("dl")) {
            collect_blocks(d, node->children, depth + 1);
            continue;
        }
        if (TAG("hr")) {
            flush_open_para(d);
            Block *b = block_new(BLK_HR);
            xmlChar *id = xmlGetProp(node, BAD_CAST "id");
            b->is_answer_hr = id && strcmp((const char *)id, "answer") == 0;
            xmlFree(id);
            g_ptr_array_add(d->blocks, b);
            continue;
        }
        if (tag[0] == 'h' && tag[1] >= '1' && tag[1] <= '6' && !tag[2]) {
            flush_open_para(d);
            Block *b = block_new(BLK_HEADING);
            b->heading_level = (unsigned)(tag[1] - '0');
            collect_inline(d, &b->span, node->children, false, false, depth + 1);
            rich_span_trim_trailing(&b->span);
            if (b->span.text->len > 0) g_ptr_array_add(d->blocks, b);
            else block_free(b);
            continue;
        }
        if (TAG("pre")) {
            flush_open_para(d);
            Block *b = block_new(BLK_CODE);
            collect_inline(d, &b->span, node->children, true, true, depth + 1);
            /* Trim only trailing newline inside <pre> so closing fence isn't an extra blank line. */
            while (b->span.text->len > 0 && b->span.text->str[b->span.text->len - 1] == '\n') {
                g_string_truncate(b->span.text, b->span.text->len - 1);
            }
            if (b->span.text->len > 0) g_ptr_array_add(d->blocks, b);
            else block_free(b);
            continue;
        }
        if (TAG("blockquote")) {
            flush_open_para(d);
            Block *b = block_new(BLK_QUOTE);
            collect_inline(d, &b->span, node->children, false, false, depth + 1);
            rich_span_trim_trailing(&b->span);
            if (b->span.text->len > 0) g_ptr_array_add(d->blocks, b);
            else block_free(b);
            continue;
        }
        if (TAG("details")) {
            flush_open_para(d);
            Block *b = block_new(BLK_HINT);
            collect_inline(d, &b->span, node->children, false, false, depth + 1);
            rich_span_trim_trailing(&b->span);
            if (b->span.text->len > 0) g_ptr_array_add(d->blocks, b);
            else block_free(b);
            continue;
        }
        if (TAG("ul") || TAG("ol")) {
            flush_open_para(d);
            if (d->list_depth < 8) {
                unsigned start_n = 1;
                if (TAG("ol")) {
                    xmlChar *st = xmlGetProp(node, BAD_CAST "start");
                    if (st && *st) {
                        long v = strtol((const char *)st, NULL, 10);
                        if (v > 0 && v < 100000) start_n = (unsigned)v;
                    }
                    xmlFree(st);
                }
                d->lists[d->list_depth++] = (ListFrame){ .is_ol = TAG("ol"), .counter = start_n };
                collect_blocks(d, node->children, depth + 1);
                d->list_depth--;
            } else {
                collect_blocks(d, node->children, depth + 1);
            }
            continue;
        }
        if (TAG("li")) {
            flush_open_para(d);
            Block *b = block_new(BLK_LIST_ITEM);
            b->list_depth = d->list_depth > 0 ? MIN(d->list_depth - 1u, 4u) : 0u;
            if (d->list_depth > 0 && d->lists[d->list_depth - 1].is_ol) {
                b->list_marker = g_strdup_printf("%u.", d->lists[d->list_depth - 1].counter++);
            } else {
                b->list_marker = g_strdup("•");
            }
            /* Collect inline content of this <li>; recurse nested lists cleanly as sibling blocks. */
            for (xmlNodePtr child = node->children; child; child = child->next) {
                if (child->type == XML_ELEMENT_NODE &&
                    (strcmp((const char *)child->name, "ul") == 0 ||
                     strcmp((const char *)child->name, "ol") == 0)) {
                    rich_span_trim_trailing(&b->span);
                    if (b->span.text->len > 0) {
                        g_ptr_array_add(d->blocks, b);
                        b = NULL;
                    }
                    xmlNodePtr saved = child->next;
                    child->next = NULL;
                    collect_blocks(d, child, depth + 1);
                    child->next = saved;
                } else {
                    if (!b) b = block_new(BLK_PARAGRAPH);
                    xmlNodePtr saved = child->next;
                    child->next = NULL;
                    collect_inline(d, &b->span, child, false, false, depth + 1);
                    child->next = saved;
                }
            }
            if (b) {
                rich_span_trim_trailing(&b->span);
                if (b->span.text->len > 0) g_ptr_array_add(d->blocks, b);
                else block_free(b);
            }
            continue;
        }
        if (TAG("table")) {
            flush_open_para(d);
            Block *b = block_new(BLK_TABLE);
            b->rows = g_ptr_array_new_with_free_func(table_row_free);
            collect_table_rows(d, node->children, b->rows, depth + 1);
            if (b->rows->len > 0) g_ptr_array_add(d->blocks, b);
            else block_free(b);
            continue;
        }
        if (TAG("img") && !d->open_para) {
            xmlChar *src = xmlGetProp(node, BAD_CAST "src");
            GdkPixbuf *img = d->images++ < RL_MAX_IMAGES ? open_image(d, (const char *)src, d->col_w) : NULL;
            xmlFree(src);
            if (img) {
                Block *b = block_new(BLK_IMAGE);
                b->image = img;
                g_ptr_array_add(d->blocks, b);
            } else {
                xmlChar *alt = xmlGetProp(node, BAD_CAST "alt");
                d->warnings |= MISSING_IMAGE;
                append_text_bytes(d, ensure_open_para(d), alt && *alt ? (const char *)alt : "▧", false);
                xmlFree(alt);
            }
            continue;
        }

        /* Check display math <div data-latex="..."> or <span class="recolo-math-display" data-latex="..."> */
        xmlChar *latex = xmlGetProp(node, BAD_CAST "data-latex");
        xmlChar *cls_prop = xmlGetProp(node, BAD_CAST "class");
        const char *cls = (const char *)cls_prop;
        if (latex) {
            bool display = TAG("div") || (cls && (has_class(cls, "recolo-math-display") ||
                                                  has_class(cls, "math-display")));
            if (display) {
                flush_open_para(d);
                GdkPixbuf *eq = eval_formula_budgeted(d, (const char *)latex, true, d->col_w);
                xmlFree(latex);
                xmlFree(cls_prop);
                if (eq) {
                    Block *b = block_new(BLK_MATH_DISPLAY);
                    b->image = eq;
                    g_ptr_array_add(d->blocks, b);
                    continue;
                }
                d->warnings |= PLAIN_FORMULA;
                Block *fb = block_new(BLK_PARAGRAPH);
                unsigned fstart = (unsigned)fb->span.text->len;
                collect_inline(d, &fb->span, node->children, false, false, depth + 1);
                rich_span_trim_trailing(&fb->span);
                if (fb->span.text->len > fstart) {
                    span_attr(&fb->span, fstart, pango_attr_family_new("monospace"));
                    span_pill(&fb->span, fstart, PILL_CODE);
                    g_ptr_array_add(d->blocks, fb);
                } else {
                    block_free(fb);
                }
                continue;
            }
            xmlFree(latex);
        }

        if (TAG("div")) {
            if (cls && has_class(cls, "recolo-type-diff")) {
                xmlFree(cls_prop);
                flush_open_para(d);
                Block *b = block_new(BLK_TYPE_DIFF);
                collect_inline(d, &b->span, node->children, false, false, depth + 1);
                rich_span_trim_trailing(&b->span);
                if (b->span.text->len > 0) g_ptr_array_add(d->blocks, b);
                else block_free(b);
                continue;
            }
            if (cls && has_class(cls, "recolo-hint")) {
                xmlFree(cls_prop);
                flush_open_para(d);
                Block *b = block_new(BLK_HINT);
                collect_inline(d, &b->span, node->children, false, false, depth + 1);
                rich_span_trim_trailing(&b->span);
                if (b->span.text->len > 0) g_ptr_array_add(d->blocks, b);
                else block_free(b);
                continue;
            }
            xmlFree(cls_prop);
            flush_open_para(d);
            if (has_block_descendant(node->children)) {
                collect_blocks(d, node->children, depth + 1);
                flush_open_para(d);
            } else {
                collect_inline(d, ensure_open_para(d), node->children, false, false, depth + 1);
                flush_open_para(d);
            }
            continue;
        }
        xmlFree(cls_prop);

        if (TAG("p") || TAG("dt") || TAG("dd") || TAG("figcaption")) {
            flush_open_para(d);
            RichSpan *sp = ensure_open_para(d);
            unsigned pstart = (unsigned)sp->text->len;
            collect_inline(d, sp, node->children, false, false, depth + 1);
            if (TAG("dt") && sp->text->len > pstart) {
                span_attr(sp, pstart, pango_attr_weight_new(PANGO_WEIGHT_SEMIBOLD));
            } else if (TAG("figcaption") && sp->text->len > pstart) {
                span_attr(sp, pstart, pango_attr_scale_new(0.86));
                span_attr(sp, pstart, fg_attr(d->th.muted));
            }
            flush_open_para(d);
            continue;
        }

        /* Inline element at block level: append into current open paragraph. */
        xmlNodePtr saved = node->next;
        node->next = NULL;
        collect_inline(d, ensure_open_para(d), node, false, false, depth + 1);
        node->next = saved;
#undef TAG
    }
}

static PangoContext *ensure_pango_context(void) {
    if (!g_pango_ctx) {
        g_pango_ctx = pango_font_map_create_context(pango_cairo_font_map_get_default());
        pango_cairo_context_set_shape_renderer(g_pango_ctx, draw_shape, NULL, NULL);
        cairo_font_options_t *fo = cairo_font_options_create();
        cairo_font_options_set_antialias(fo, CAIRO_ANTIALIAS_GRAY);
        cairo_font_options_set_hint_style(fo, CAIRO_HINT_STYLE_SLIGHT);
        cairo_font_options_set_hint_metrics(fo, CAIRO_HINT_METRICS_ON);
        pango_cairo_context_set_font_options(g_pango_ctx, fo);
        cairo_font_options_destroy(fo);
    }
    return g_pango_ctx;
}

static PangoLayout *make_layout(PangoContext *ctx, const char *family, double px_size,
                                int width_px, int spacing_px, PangoAlignment align,
                                const RichSpan *span) {
    PangoLayout *layout = pango_layout_new(ctx);
    PangoFontDescription *font = pango_font_description_from_string(family);
    pango_font_description_set_absolute_size(font, px_size * PANGO_SCALE);
    pango_layout_set_font_description(layout, font);
    pango_font_description_free(font);
    if (width_px > 0) {
        pango_layout_set_width(layout, width_px * PANGO_SCALE);
        pango_layout_set_wrap(layout, PANGO_WRAP_WORD_CHAR);
    } else {
        pango_layout_set_width(layout, -1);
    }
    pango_layout_set_spacing(layout, spacing_px * PANGO_SCALE);
    pango_layout_set_alignment(layout, align);
    pango_layout_set_text(layout, span->text->str, (int)span->text->len);
    pango_layout_set_attributes(layout, span->attrs);
    return layout;
}

static void paint_inline_pills(cairo_t *cr, PangoLayout *layout, const GArray *pills,
                               const Theme *th, double origin_x, double origin_y) {
    if (!pills || pills->len == 0) return;
    PangoLayoutIter *iter = pango_layout_get_iter(layout);
    do {
        PangoLayoutLine *line = pango_layout_iter_get_line_readonly(iter);
        if (!line || line->length <= 0) continue;
        int lstart = line->start_index;
        int lend = lstart + line->length;
        PangoRectangle lrect;
        pango_layout_iter_get_line_extents(iter, NULL, &lrect);
        double ly = origin_y + (double)lrect.y / PANGO_SCALE;
        double lh = (double)lrect.height / PANGO_SCALE;

        for (guint i = 0; i < pills->len; ++i) {
            const Pill *p = &g_array_index(pills, Pill, i);
            int s = MAX((int)p->start, lstart);
            int e = MIN((int)p->end, lend);
            if (s >= e) continue;
            int x0 = 0, x1 = 0;
            pango_layout_line_index_to_x(line, s, FALSE, &x0);
            pango_layout_line_index_to_x(line, e, FALSE, &x1);
            if (x0 > x1) { int t = x0; x0 = x1; x1 = t; }
            double px = origin_x + (double)(lrect.x + x0) / PANGO_SCALE;
            double pw = (double)(x1 - x0) / PANGO_SCALE;
            if (pw < 1.0) continue;

            Rgb fill = th->code_bg;
            Rgb stroke = th->border;
            double stroke_alpha = 0.0;
            double hpad = 3.0;
            double rad = 5.0;
            switch (p->kind) {
                case PILL_CLOZE_ACTIVE:
                case PILL_CLOZE_PREVIEW:
                    fill = th->info_soft;
                    stroke = th->info;
                    stroke_alpha = 0.34;
                    hpad = 4.0;
                    rad = fmin(lh * 0.48, 12.0);
                    break;
                case PILL_CLOZE_REVEAL:
                    fill = th->ok_soft;
                    stroke = th->ok;
                    stroke_alpha = 0.36;
                    hpad = 4.0;
                    rad = fmin(lh * 0.48, 12.0);
                    break;
                case PILL_TYPE_GOOD:
                    fill = th->ok_soft;
                    hpad = 1.5;
                    rad = 4.0;
                    break;
                case PILL_TYPE_BAD:
                    fill = th->danger_soft;
                    hpad = 1.5;
                    rad = 4.0;
                    break;
                case PILL_TYPE_MISSED:
                    fill = th->missed_bg;
                    hpad = 1.5;
                    rad = 4.0;
                    break;
                case PILL_CODE:
                    fill = th->code_bg;
                    stroke = th->border;
                    stroke_alpha = 0.85;
                    hpad = 2.5;
                    rad = 5.0;
                    break;
                case PILL_MARK:
                    fill = th->warn_soft;
                    hpad = 2.5;
                    rad = 4.0;
                    break;
                default:
                    continue;
            }
            double rx = px - hpad;
            double ry = ly - 0.5;
            double rw = pw + 2.0 * hpad;
            double rh = lh + 1.0;
            rounded_rect(cr, rx, ry, rw, rh, rad);
            cairo_set_source_rgb(cr, fill.r, fill.g, fill.b);
            cairo_fill_preserve(cr);
            if (stroke_alpha > 0.0) {
                cairo_set_source_rgba(cr, stroke.r, stroke.g, stroke.b, stroke_alpha);
                cairo_set_line_width(cr, 1.0);
                cairo_stroke(cr);
            } else {
                cairo_new_path(cr);
            }
        }
    } while (pango_layout_iter_next_line(iter));
    pango_layout_iter_free(iter);
}

static void measure_table(Block *b, PangoContext *ctx, double base_px, unsigned col_w) {
    unsigned ncols = 0;
    for (guint r = 0; r < b->rows->len; ++r) {
        TableRow *row = g_ptr_array_index(b->rows, r);
        if (row->cells->len > ncols) ncols = row->cells->len;
    }
    if (ncols == 0) return;
    b->table_cols = ncols;
    b->col_widths = g_new0(int, ncols);
    b->row_heights = g_new0(int, b->rows->len);
    b->cell_layouts = g_ptr_array_new_with_free_func(g_object_unref);

    const int pad_x = 12;
    const int pad_y = 7;
    double cell_px = base_px * 0.90;

    /* Pass 1: measure natural single-line widths per column. */
    for (guint r = 0; r < b->rows->len; ++r) {
        TableRow *row = g_ptr_array_index(b->rows, r);
        for (guint c = 0; c < row->cells->len; ++c) {
            TableCell *tc = g_ptr_array_index(row->cells, c);
            PangoLayout *l = make_layout(ctx, "sans-serif", cell_px, -1, 4, PANGO_ALIGN_LEFT, &tc->span);
            int w = 0, h = 0;
            pango_layout_get_pixel_size(l, &w, &h);
            g_object_unref(l);
            int want = MAX(36, w + 2 * pad_x);
            if (want > b->col_widths[c]) b->col_widths[c] = want;
        }
    }
    int sum_w = 0;
    for (unsigned c = 0; c < ncols; ++c) sum_w += b->col_widths[c];
    int avail = (int)col_w;
    if (sum_w > avail && sum_w > 0) {
        int used = 0;
        for (unsigned c = 0; c < ncols; ++c) {
            int scaled = (int)floor((double)b->col_widths[c] * (double)avail / (double)sum_w);
            b->col_widths[c] = MAX(28, scaled);
            used += b->col_widths[c];
        }
        /* Trim rounding excess from widest column so table never exceeds avail. */
        while (used > avail) {
            unsigned best = 0;
            for (unsigned c = 1; c < ncols; ++c) {
                if (b->col_widths[c] > b->col_widths[best]) best = c;
            }
            if (b->col_widths[best] <= 16) break;
            b->col_widths[best]--;
            used--;
        }
        b->table_w = used;
    } else {
        b->table_w = MAX(1, sum_w);
    }

    /* Pass 2: wrap each cell to final column width and compute row heights. */
    int total_h = 0;
    for (guint r = 0; r < b->rows->len; ++r) {
        TableRow *row = g_ptr_array_index(b->rows, r);
        int rh = (int)ceil(cell_px) + 2 * pad_y;
        for (unsigned c = 0; c < ncols; ++c) {
            PangoLayout *l = NULL;
            if (c < row->cells->len) {
                TableCell *tc = g_ptr_array_index(row->cells, c);
                int inner_w = MAX(8, b->col_widths[c] - 2 * pad_x);
                l = make_layout(ctx, "sans-serif", cell_px, inner_w, 4, PANGO_ALIGN_LEFT, &tc->span);
                int ch = 0;
                pango_layout_get_pixel_size(l, NULL, &ch);
                if (ch + 2 * pad_y > rh) rh = ch + 2 * pad_y;
            } else {
                RichSpan empty = {0};
                rich_span_init(&empty);
                l = make_layout(ctx, "sans-serif", cell_px, 16, 4, PANGO_ALIGN_LEFT, &empty);
                rich_span_clear(&empty);
            }
            g_ptr_array_add(b->cell_layouts, l);
        }
        b->row_heights[r] = rh;
        total_h += rh;
    }
    b->measured_h = total_h;
}

static void paint_table(cairo_t *cr, const Block *b, const Theme *th, double col_x, double y, unsigned col_w) {
    if (!b->rows || b->rows->len == 0 || b->table_cols == 0) return;
    const int pad_x = 12;
    const int pad_y = 7;
    double tx = col_x + floor(((double)col_w - (double)b->table_w) * 0.5);
    double tw = (double)b->table_w;
    double th_h = (double)b->measured_h;

    cairo_save(cr);
    rounded_rect(cr, tx, y, tw, th_h, 8.0);
    cairo_clip(cr);

    double ry = y;
    unsigned body_row_idx = 0;
    for (guint r = 0; r < b->rows->len; ++r) {
        TableRow *row = g_ptr_array_index(b->rows, r);
        int rh = b->row_heights[r];
        bool is_hdr = row->cells->len > 0 && ((TableCell *)g_ptr_array_index(row->cells, 0))->header;
        if (is_hdr) {
            cairo_set_source_rgb(cr, th->code_bg.r, th->code_bg.g, th->code_bg.b);
            cairo_rectangle(cr, tx, ry, tw, rh);
            cairo_fill(cr);
        } else {
            if ((body_row_idx % 2u) == 1u) {
                cairo_set_source_rgb(cr, th->surface_tint.r, th->surface_tint.g, th->surface_tint.b);
                cairo_rectangle(cr, tx, ry, tw, rh);
                cairo_fill(cr);
            }
            body_row_idx++;
        }
        if (r > 0) {
            cairo_set_source_rgb(cr, th->border.r, th->border.g, th->border.b);
            cairo_set_line_width(cr, 1.0);
            cairo_move_to(cr, tx, ry + 0.5);
            cairo_line_to(cr, tx + tw, ry + 0.5);
            cairo_stroke(cr);
        }
        double cx = tx;
        for (unsigned c = 0; c < b->table_cols; ++c) {
            if (c > 0) {
                cairo_set_source_rgb(cr, th->border.r, th->border.g, th->border.b);
                cairo_set_line_width(cr, 1.0);
                cairo_move_to(cr, cx + 0.5, ry);
                cairo_line_to(cr, cx + 0.5, ry + rh);
                cairo_stroke(cr);
            }
            PangoLayout *l = g_ptr_array_index(b->cell_layouts, r * b->table_cols + c);
            if (c < row->cells->len) {
                TableCell *tc = g_ptr_array_index(row->cells, c);
                paint_inline_pills(cr, l, tc->span.pills, th, cx + pad_x, ry + pad_y);
            }
            cairo_set_source_rgb(cr, th->ink.r, th->ink.g, th->ink.b);
            cairo_move_to(cr, cx + pad_x, ry + pad_y);
            pango_cairo_show_layout(cr, l);
            cx += b->col_widths[c];
        }
        ry += rh;
    }
    cairo_restore(cr);

    /* Crisp rounded outer hairline frame. */
    rounded_rect(cr, tx + 0.5, y + 0.5, tw - 1.0, th_h - 1.0, 8.0);
    cairo_set_source_rgb(cr, th->border.r, th->border.g, th->border.b);
    cairo_set_line_width(cr, 1.0);
    cairo_stroke(cr);
}

RlPixels *rl_render(const char *vault, const char *html, unsigned width, bool night) {
    RlPixels *out = g_new0(RlPixels, 1);
    if (!vault || !html || !width || width > 4096) return out;
    ensure_inv_alpha();

    int pad_x = width < 240 ? 4 : (width < 420 ? 14 : 24);
    int pad_y = width < 240 ? 4 : (width < 420 ? 12 : 18);
    unsigned avail_w = width > (unsigned)(2 * pad_x) ? width - (unsigned)(2 * pad_x) : 1u;
    unsigned col_w = MIN(RL_MAX_CONTENT_W, avail_w);
    double col_x = floor(((double)width - (double)col_w) * 0.5);
    double base_px = width < 390 ? 17.5 : 19.5;
    int line_spacing = width < 390 ? 5 : 6;

    Document d = {
        .vault = vault,
        .th = card_theme(night),
        .blocks = g_ptr_array_new_with_free_func(block_free),
        .col_w = col_w,
        .night = night,
        .deadline = g_get_monotonic_time() + 2500000,
    };

    htmlDocPtr doc = htmlReadMemory(html, (int)strlen(html), NULL, "UTF-8",
        HTML_PARSE_NONET | HTML_PARSE_NOERROR | HTML_PARSE_NOWARNING | HTML_PARSE_RECOVER);
    if (doc) {
        collect_blocks(&d, xmlDocGetRootElement(doc), 0);
        flush_open_para(&d);
        xmlFreeDoc(doc);
    }

    PangoContext *ctx = ensure_pango_context();
    static const double h_scales[6] = { 1.50, 1.30, 1.14, 1.02, 0.94, 0.88 };

    /* Measure all blocks and compute total vertical height. */
    int total_h = pad_y;
    for (guint i = 0; i < d.blocks->len; ++i) {
        Block *b = g_ptr_array_index(d.blocks, i);
        bool first = (i == 0);
        bool last = (i + 1 == d.blocks->len);
        int mt = 0, mb = 0;

        switch (b->kind) {
            case BLK_PARAGRAPH:
                b->layout = make_layout(ctx, "sans-serif", base_px, (int)col_w, line_spacing,
                                        PANGO_ALIGN_CENTER, &b->span);
                pango_layout_get_pixel_size(b->layout, NULL, &b->measured_h);
                mb = last ? 0 : 10;
                break;

            case BLK_HEADING: {
                unsigned lv = CLAMP(b->heading_level, 1u, 6u);
                double hpx = base_px * h_scales[lv - 1u];
                span_attr(&b->span, 0, pango_attr_weight_new(PANGO_WEIGHT_BOLD));
                b->layout = make_layout(ctx, "sans-serif", hpx, (int)col_w, 4,
                                        PANGO_ALIGN_CENTER, &b->span);
                pango_layout_get_pixel_size(b->layout, NULL, &b->measured_h);
                mt = first ? 0 : 14;
                mb = last ? 0 : 8;
                break;
            }

            case BLK_HR:
                b->measured_h = 2;
                mt = first ? 6 : (width < 390 ? 12 : 18);
                mb = last ? 6 : (width < 390 ? 12 : 18);
                break;

            case BLK_CODE: {
                int inner_w = MAX(16, (int)col_w - 32);
                b->layout = make_layout(ctx, "monospace", base_px * 0.84, inner_w, 4,
                                        PANGO_ALIGN_LEFT, &b->span);
                pango_layout_get_pixel_size(b->layout, NULL, &b->content_h);
                b->measured_h = b->content_h + 24;
                mt = first ? 0 : 6;
                mb = last ? 0 : 12;
                break;
            }

            case BLK_QUOTE: {
                int inner_w = MAX(16, (int)col_w - 34);
                b->layout = make_layout(ctx, "sans-serif", base_px * 0.96, inner_w, line_spacing,
                                        PANGO_ALIGN_LEFT, &b->span);
                pango_layout_get_pixel_size(b->layout, NULL, &b->content_h);
                b->measured_h = b->content_h + 20;
                mt = first ? 0 : 6;
                mb = last ? 0 : 12;
                break;
            }

            case BLK_HINT: {
                int inner_w = MAX(16, (int)col_w - 28);
                b->layout = make_layout(ctx, "sans-serif", base_px * 0.92, inner_w, line_spacing,
                                        PANGO_ALIGN_LEFT, &b->span);
                pango_layout_get_pixel_size(b->layout, NULL, &b->content_h);
                b->measured_h = b->content_h + 20;
                mt = first ? 0 : 8;
                mb = last ? 0 : 12;
                break;
            }

            case BLK_TYPE_DIFF: {
                int max_inner = MAX(16, (int)col_w - 32);
                PangoLayout *probe = make_layout(ctx, "monospace", base_px * 0.92, -1, 7,
                                                 PANGO_ALIGN_LEFT, &b->span);
                int nat_w = 0;
                pango_layout_get_pixel_size(probe, &nat_w, NULL);
                g_object_unref(probe);
                int inner_w = MIN(max_inner, MAX(nat_w, 1));
                b->layout = make_layout(ctx, "monospace", base_px * 0.92, inner_w, 7,
                                        PANGO_ALIGN_LEFT, &b->span);
                int cw = 0;
                pango_layout_get_pixel_size(b->layout, &cw, &b->content_h);
                b->table_w = MIN((int)col_w, MAX(cw, 40) + 32);
                b->measured_h = b->content_h + 22;
                mt = first ? 0 : 8;
                mb = last ? 0 : 12;
                break;
            }

            case BLK_LIST_ITEM: {
                int gutter = 26 + (int)b->list_depth * 18;
                int inner_w = MAX(16, (int)col_w - gutter);
                b->layout = make_layout(ctx, "sans-serif", base_px, inner_w, line_spacing,
                                        PANGO_ALIGN_LEFT, &b->span);
                pango_layout_get_pixel_size(b->layout, NULL, &b->measured_h);
                bool next_is_li = !last && ((Block *)g_ptr_array_index(d.blocks, i + 1))->kind == BLK_LIST_ITEM;
                mb = next_is_li ? 5 : (last ? 0 : 10);
                break;
            }

            case BLK_IMAGE:
                b->measured_h = b->image ? gdk_pixbuf_get_height(b->image) : 0;
                mt = first ? 0 : 8;
                mb = last ? 0 : 10;
                break;

            case BLK_MATH_DISPLAY:
                b->measured_h = b->image ? gdk_pixbuf_get_height(b->image) : 0;
                mt = first ? 2 : 10;
                mb = last ? 2 : 12;
                break;

            case BLK_TABLE:
                measure_table(b, ctx, base_px, col_w);
                mt = first ? 0 : 8;
                mb = last ? 0 : 12;
                break;
        }
        b->margin_top = mt;
        b->margin_bottom = mb;
        total_h += mt + b->measured_h + mb;
    }
    total_h += pad_y;

    unsigned h = (unsigned)MAX(1, total_h);
    unsigned limit = MIN(8192u, (12u * 1024u * 1024u) / width);
    if (h > limit) {
        d.warnings |= TOO_LONG;
        h = limit;
    }

    out->warnings = d.warnings;
    out->width = width;
    out->height = h;
    out->rgba = g_malloc0_n((size_t)width * h, 4);

    cairo_surface_t *surf = cairo_image_surface_create_for_data(
        out->rgba, CAIRO_FORMAT_ARGB32, (int)width, (int)h, (int)(4u * width));
    cairo_t *cr = cairo_create(surf);
    cairo_set_antialias(cr, CAIRO_ANTIALIAS_BEST);

    /* Paint all blocks. */
    double y = (double)pad_y;
    for (guint i = 0; i < d.blocks->len; ++i) {
        Block *b = g_ptr_array_index(d.blocks, i);
        y += b->margin_top;
        if (y >= (double)h) break;

        switch (b->kind) {
            case BLK_PARAGRAPH:
            case BLK_HEADING:
                paint_inline_pills(cr, b->layout, b->span.pills, &d.th, col_x, y);
                cairo_set_source_rgb(cr, d.th.ink.r, d.th.ink.g, d.th.ink.b);
                cairo_move_to(cr, col_x, y);
                pango_cairo_show_layout(cr, b->layout);
                break;

            case BLK_HR: {
                double rw = fmax(40.0, (double)col_w * (b->is_answer_hr ? 0.88 : 0.72));
                double rx = col_x + ((double)col_w - rw) * 0.5;
                double ry = floor(y) + 0.5;
                cairo_pattern_t *pat = cairo_pattern_create_linear(rx, ry, rx + rw, ry);
                Rgb c = d.th.ink;
                double alpha = d.night ? (b->is_answer_hr ? 0.22 : 0.16) : (b->is_answer_hr ? 0.28 : 0.20);
                cairo_pattern_add_color_stop_rgba(pat, 0.0, c.r, c.g, c.b, 0.0);
                cairo_pattern_add_color_stop_rgba(pat, 0.14, c.r, c.g, c.b, alpha);
                cairo_pattern_add_color_stop_rgba(pat, 0.86, c.r, c.g, c.b, alpha);
                cairo_pattern_add_color_stop_rgba(pat, 1.0, c.r, c.g, c.b, 0.0);
                cairo_set_source(cr, pat);
                cairo_set_line_width(cr, b->is_answer_hr ? 1.5 : 1.0);
                cairo_move_to(cr, rx, ry);
                cairo_line_to(cr, rx + rw, ry);
                cairo_stroke(cr);
                cairo_pattern_destroy(pat);
                break;
            }

            case BLK_CODE:
                rounded_rect(cr, col_x + 0.5, y + 0.5, (double)col_w - 1.0, (double)b->measured_h - 1.0, 10.0);
                cairo_set_source_rgb(cr, d.th.code_bg.r, d.th.code_bg.g, d.th.code_bg.b);
                cairo_fill_preserve(cr);
                cairo_set_source_rgb(cr, d.th.border.r, d.th.border.g, d.th.border.b);
                cairo_set_line_width(cr, 1.0);
                cairo_stroke(cr);
                cairo_set_source_rgb(cr, d.th.ink.r, d.th.ink.g, d.th.ink.b);
                cairo_move_to(cr, col_x + 16.0, y + 12.0);
                pango_cairo_show_layout(cr, b->layout);
                break;

            case BLK_QUOTE:
                rounded_rect(cr, col_x, y, (double)col_w, (double)b->measured_h, 8.0);
                cairo_set_source_rgb(cr, d.th.surface_tint.r, d.th.surface_tint.g, d.th.surface_tint.b);
                cairo_fill(cr);
                rounded_rect(cr, col_x, y + 2.0, 3.5, (double)b->measured_h - 4.0, 2.0);
                cairo_set_source_rgb(cr, d.th.accent.r, d.th.accent.g, d.th.accent.b);
                cairo_fill(cr);
                paint_inline_pills(cr, b->layout, b->span.pills, &d.th, col_x + 18.0, y + 10.0);
                cairo_set_source_rgb(cr, d.th.muted.r, d.th.muted.g, d.th.muted.b);
                cairo_move_to(cr, col_x + 18.0, y + 10.0);
                pango_cairo_show_layout(cr, b->layout);
                break;

            case BLK_HINT:
                rounded_rect(cr, col_x + 0.5, y + 0.5, (double)col_w - 1.0, (double)b->measured_h - 1.0, 10.0);
                cairo_set_source_rgb(cr, d.th.surface_tint.r, d.th.surface_tint.g, d.th.surface_tint.b);
                cairo_fill_preserve(cr);
                cairo_set_source_rgb(cr, d.th.border.r, d.th.border.g, d.th.border.b);
                cairo_set_line_width(cr, 1.0);
                cairo_stroke(cr);
                paint_inline_pills(cr, b->layout, b->span.pills, &d.th, col_x + 14.0, y + 10.0);
                cairo_set_source_rgb(cr, d.th.ink.r, d.th.ink.g, d.th.ink.b);
                cairo_move_to(cr, col_x + 14.0, y + 10.0);
                pango_cairo_show_layout(cr, b->layout);
                break;

            case BLK_TYPE_DIFF: {
                double bw = (double)b->table_w;
                double bx = col_x + floor(((double)col_w - bw) * 0.5);
                int cw = 0;
                pango_layout_get_pixel_size(b->layout, &cw, NULL);
                double lx = bx + floor((bw - (double)cw) * 0.5);
                rounded_rect(cr, bx + 0.5, y + 0.5, bw - 1.0, (double)b->measured_h - 1.0, 10.0);
                cairo_set_source_rgb(cr, d.th.surface_tint.r, d.th.surface_tint.g, d.th.surface_tint.b);
                cairo_fill_preserve(cr);
                cairo_set_source_rgb(cr, d.th.border.r, d.th.border.g, d.th.border.b);
                cairo_set_line_width(cr, 1.0);
                cairo_stroke(cr);
                paint_inline_pills(cr, b->layout, b->span.pills, &d.th, lx, y + 11.0);
                cairo_set_source_rgb(cr, d.th.ink.r, d.th.ink.g, d.th.ink.b);
                cairo_move_to(cr, lx, y + 11.0);
                pango_cairo_show_layout(cr, b->layout);
                break;
            }

            case BLK_LIST_ITEM: {
                int indent = (int)b->list_depth * 18;
                int gutter = 26 + indent;
                if (b->list_marker && *b->list_marker) {
                    RichSpan ms = {0};
                    rich_span_init(&ms);
                    g_string_append(ms.text, b->list_marker);
                    PangoLayout *ml = make_layout(ctx, "sans-serif", base_px * 0.90, 22, 0, PANGO_ALIGN_RIGHT, &ms);
                    bool is_bullet = strcmp(b->list_marker, "•") == 0;
                    Rgb mc = is_bullet ? d.th.accent : d.th.muted;
                    cairo_set_source_rgb(cr, mc.r, mc.g, mc.b);
                    cairo_move_to(cr, col_x + indent, y + 1.0);
                    pango_cairo_show_layout(cr, ml);
                    g_object_unref(ml);
                    rich_span_clear(&ms);
                }
                paint_inline_pills(cr, b->layout, b->span.pills, &d.th, col_x + gutter, y);
                cairo_set_source_rgb(cr, d.th.ink.r, d.th.ink.g, d.th.ink.b);
                cairo_move_to(cr, col_x + gutter, y);
                pango_cairo_show_layout(cr, b->layout);
                break;
            }

            case BLK_IMAGE:
                if (b->image) {
                    int iw = gdk_pixbuf_get_width(b->image);
                    int ih = gdk_pixbuf_get_height(b->image);
                    double ix = col_x + floor(((double)col_w - (double)iw) * 0.5);
                    cairo_save(cr);
                    rounded_rect(cr, ix, y, iw, ih, 10.0);
                    cairo_clip(cr);
                    gdk_cairo_set_source_pixbuf(cr, b->image, ix, y);
                    cairo_paint(cr);
                    cairo_restore(cr);
                    rounded_rect(cr, ix + 0.5, y + 0.5, iw - 1.0, ih - 1.0, 10.0);
                    cairo_set_source_rgb(cr, d.th.border.r, d.th.border.g, d.th.border.b);
                    cairo_set_line_width(cr, 1.0);
                    cairo_stroke(cr);
                }
                break;

            case BLK_MATH_DISPLAY:
                if (b->image) {
                    int iw = gdk_pixbuf_get_width(b->image);
                    double ix = col_x + floor(((double)col_w - (double)iw) * 0.5);
                    gdk_cairo_set_source_pixbuf(cr, b->image, ix, y);
                    cairo_paint(cr);
                }
                break;

            case BLK_TABLE:
                paint_table(cr, b, &d.th, col_x, y, col_w);
                break;
        }
        y += b->measured_h + b->margin_bottom;
    }

    cairo_surface_flush(surf);
    cairo_destroy(cr);
    cairo_surface_destroy(surf);

    /* Fast LUT conversion from Cairo premultiplied native-endian ARGB32 to Blood straight-alpha RGBA8. */
    size_t pixels = (size_t)width * h;
    for (size_t i = 0; i < pixels; ++i) {
        uint32_t v;
        unsigned char *p = out->rgba + 4u * i;
        memcpy(&v, p, 4);
        unsigned a = v >> 24;
        if (!a) continue;
        unsigned inv = g_inv_alpha[a];
        unsigned r = (((v >> 16) & 255u) * inv + 128u) >> 8;
        unsigned g = (((v >> 8) & 255u) * inv + 128u) >> 8;
        unsigned b = ((v & 255u) * inv + 128u) >> 8;
        p[0] = (unsigned char)(r > 255u ? 255u : r);
        p[1] = (unsigned char)(g > 255u ? 255u : g);
        p[2] = (unsigned char)(b > 255u ? 255u : b);
        p[3] = (unsigned char)a;
    }

    g_ptr_array_unref(d.blocks);
    return out;
}
#endif
