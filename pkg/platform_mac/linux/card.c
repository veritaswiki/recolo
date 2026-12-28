#include "linux_host.h"
#if RECOLO_LINUX_GUI
#include <gdk/gdk.h>
#include <libxml/HTMLparser.h>
#include <pango/pangocairo.h>
#include <math.h>
#include <sys/stat.h>
#include <unistd.h>

/* The domain already chose the face and sanitized its HTML. Convert that
 * document only. Never consult raw fields, evaluate tags, or fetch URLs. */
typedef struct {
    const char *vault;
    GString *text;
    PangoAttrList *attrs;
    unsigned width, images, formulae, warnings;
    bool night;
    gint64 deadline;
} Document;

enum { MISSING_IMAGE = 1, PLAIN_FORMULA = 2, TOO_LONG = 4 };

static void clamp_image(GdkPixbufLoader *loader, int w, int h, gpointer arg) {
    double k = fmin(1, fmin(GPOINTER_TO_INT(arg) / (double)MAX(w, 1), 960.0 / MAX(h, 1)));
    gdk_pixbuf_loader_set_size(loader, MAX(1, (int)(w*k)), MAX(1, (int)(h*k)));
}

static GdkPixbuf *open_image(const Document *d, const char *src) {
    if (!src || !g_str_has_prefix(src, "recolo-asset://media/")) return NULL;
    const char *rel = src + strlen("recolo-asset://");
    if (strchr(rel + 6, '/')) return NULL;
    int fd = rl_open_media(d->vault, rel, strlen(rel));
    if (fd < 0) return NULL;
    struct stat st;
    unsigned char bytes[16384];
    ssize_t n = read(fd, bytes, sizeof bytes);
    if (n < 12 || fstat(fd, &st) || st.st_size > 64 * 1024 * 1024) { close(fd); return NULL; }
    /* Only decode passive raster formats. SVG is accepted only from the
     * application-owned equation renderer, never from an imported note. */
    const char *format = !memcmp(bytes, "\211PNG\r\n\032\n", 8) ? "png" :
                         !memcmp(bytes, "\377\330\377", 3) ? "jpeg" :
                         !memcmp(bytes, "GIF8", 4) ? "gif" :
                         !memcmp(bytes, "RIFF", 4) && !memcmp(bytes+8, "WEBP", 4) ? "webp" : NULL;
    GdkPixbufLoader *loader = format ? gdk_pixbuf_loader_new_with_type(format, NULL) : NULL;
    if (!loader) { close(fd); return NULL; }
    g_signal_connect(loader, "size-prepared", G_CALLBACK(clamp_image), GINT_TO_POINTER((int)d->width));
    size_t total = 0;
    while (n > 0) {
        total += (size_t)n;
        if (total > 64 * 1024 * 1024 || !gdk_pixbuf_loader_write(loader, bytes, n, NULL)) break;
        n = read(fd, bytes, sizeof bytes);
    }
    close(fd);
    GdkPixbuf *raw = gdk_pixbuf_loader_close(loader, NULL) && !n ? gdk_pixbuf_loader_get_pixbuf(loader) : NULL;
    GdkPixbuf *img = raw ? gdk_pixbuf_apply_embedded_orientation(raw) : NULL;
    g_object_unref(loader);
    return img;
}

static void break_line(Document *d) {
    size_t n = d->text->len;
    if (n && d->text->str[n-1] != '\n') g_string_append_c(d->text, '\n');
}

static void attribute(Document *d, unsigned from, PangoAttribute *a) {
    a->start_index = from;
    a->end_index = (unsigned)d->text->len;
    pango_attr_list_insert(d->attrs, a);
}

static gpointer clone_image(gconstpointer img) { return g_object_ref((void *)img); }

static void picture(Document *d, GdkPixbuf *img, bool inline_mode) {
    if (!inline_mode) break_line(d);
    unsigned start = d->text->len;
    g_string_append(d->text, "\xef\xbf\xbc");
    int w = gdk_pixbuf_get_width(img), h = gdk_pixbuf_get_height(img);
    PangoRectangle rect = {0, -(h - (inline_mode ? 4 : 0)) * PANGO_SCALE, w * PANGO_SCALE, h * PANGO_SCALE};
    attribute(d, start, pango_attr_shape_new_with_data(&rect, &rect, img, clone_image, g_object_unref));
    if (!inline_mode) break_line(d);
}

static void draw_shape(cairo_t *cr, PangoAttrShape *shape, gboolean path, gpointer arg) {
    (void)arg;
    if (path || !shape->data) return;
    double x, y;
    cairo_get_current_point(cr, &x, &y);
    cairo_save(cr);
    gdk_cairo_set_source_pixbuf(cr, shape->data, round(x), round(y + (double)shape->ink_rect.y / PANGO_SCALE));
    cairo_paint(cr);
    cairo_restore(cr);
}

static void append(Document *d, xmlNodePtr node, bool literal, unsigned depth) {
    if (depth >= 64) { d->warnings |= TOO_LONG; return; }
    for (; node; node = node->next) {
        if (d->text->len >= 131072) { d->warnings |= TOO_LONG; return; }
        if (node->type == XML_TEXT_NODE) {
            if (node->content) {
                const char *t = (const char *)node->content;
                size_t len = strlen(t);
                if (!literal && (*t == '\n' || *t == '\r') && !t[strspn(t, "\r\n\t ")]) continue;
                if (len > 131072 - d->text->len) {
                    len = 131072 - d->text->len;
                    while (((unsigned char)t[len] & 0xc0) == 0x80) len--;
                    d->warnings |= TOO_LONG;
                }
                if (literal) g_string_append_len(d->text, t, len);
                else {
                    /* Template indentation next to hr, br or a block is not
                     * a series of empty lines. Preserve explicit breaks. */
                    for (size_t i = 0; i < len; i++) {
                        if (g_ascii_isspace(t[i])) {
                            if (d->text->len && !g_ascii_isspace(d->text->str[d->text->len - 1]))
                                g_string_append_c(d->text, ' ');
                        } else g_string_append_c(d->text, t[i]);
                    }
                }
            }
            continue;
        }
        if (node->type != XML_ELEMENT_NODE) continue;
        const char *tag = (const char *)node->name;
#define TAG(s) (strcmp(tag, s) == 0)
        if (TAG("script") || TAG("head") || TAG("style") || TAG("iframe") || TAG("object")) continue;
        if (TAG("br")) { g_string_append_c(d->text, '\n'); continue; }
        if (TAG("hr")) { break_line(d); g_string_append(d->text, "────────\n"); continue; }
        if (TAG("img")) {
            xmlChar *src = xmlGetProp(node, BAD_CAST "src");
            GdkPixbuf *image = d->images++ < 12 ? open_image(d, (const char *)src) : NULL;
            if (image) picture(d, image, false);
            else {
                xmlChar *alt = xmlGetProp(node, BAD_CAST "alt");
                d->warnings |= MISSING_IMAGE;
                g_string_append(d->text, alt && *alt ? (const char *)alt : "▧");
                xmlFree(alt);
            }
            xmlFree(src);
            continue;
        }
        bool heading = tag[0] == 'h' && tag[1] >= '1' && tag[1] <= '6' && !tag[2];
        bool block = heading || TAG("div") || TAG("p") || TAG("li") || TAG("tr") || TAG("pre") || TAG("blockquote");
        if (block) break_line(d);
        if (TAG("li")) g_string_append(d->text, "•  ");
        if (TAG("td") || TAG("th")) g_string_append(d->text, "    ");
        xmlChar *latex = xmlGetProp(node, BAD_CAST "data-latex");
        if (latex) {
            bool display = TAG("div");
            GdkPixbuf *eq = d->formulae++ < 16 && g_get_monotonic_time() < d->deadline ?
                rl_formula((const char *)latex, display, d->night, d->width) : NULL;
            xmlFree(latex);
            if (eq) { picture(d, eq, !display); continue; }
            d->warnings |= PLAIN_FORMULA;
        }
        unsigned start = d->text->len;
        append(d, node->children, literal || TAG("pre"), depth+1);
        if (start != d->text->len) {
            if (heading || TAG("th") || TAG("b") || TAG("strong")) attribute(d, start, pango_attr_weight_new(PANGO_WEIGHT_BOLD));
            if (heading) attribute(d, start, pango_attr_scale_new(tag[1] == '1' ? 1.45 : 1.18));
            if (TAG("em") || TAG("i")) attribute(d, start, pango_attr_style_new(PANGO_STYLE_ITALIC));
            if (TAG("pre") || TAG("code")) attribute(d, start, pango_attr_family_new("monospace"));
            if (TAG("s") || TAG("del")) attribute(d, start, pango_attr_strikethrough_new(TRUE));
            if (TAG("u")) attribute(d, start, pango_attr_underline_new(PANGO_UNDERLINE_SINGLE));
            if (TAG("sup") || TAG("sub")) {
                attribute(d, start, pango_attr_scale_new(0.75));
                attribute(d, start, pango_attr_rise_new((TAG("sup") ? 7 : -5)*PANGO_SCALE));
            }
            xmlChar *c = xmlGetProp(node, BAD_CAST "class");
            if (c && (strstr((char *)c, "cloze-active") || strstr((char *)c, "cloze-reveal"))) {
                attribute(d, start, pango_attr_weight_new(PANGO_WEIGHT_BOLD));
                attribute(d, start, d->night ? pango_attr_foreground_new(65535, 44718, 35980) :
                                             pango_attr_foreground_new(41634, 14906, 7453));
            }
            xmlFree(c);
        }
        if (block) break_line(d);
#undef TAG
    }
}

RlPixels *rl_render(const char *vault, const char *html, unsigned width, bool night) {
    RlPixels *out = g_new0(RlPixels, 1);
    if (!vault || !html || !width || width > 4096) return out;
    int pad = width < 240 ? 3 : 12;
    Document d = { .text = g_string_new(NULL), .attrs = pango_attr_list_new(),
        .vault = vault, .width = width > 2u*pad ? width - 2u*pad : 1u, .night = night,
        .deadline = g_get_monotonic_time() + 2500000 };
    htmlDocPtr doc = htmlReadMemory(html, (int)strlen(html), NULL, "UTF-8",
        HTML_PARSE_NONET | HTML_PARSE_NOERROR | HTML_PARSE_NOWARNING | HTML_PARSE_RECOVER);
    if (doc) {
        append(&d, xmlDocGetRootElement(doc), false, 0);
        xmlFreeDoc(doc);
    }
    while (d.text->len && g_ascii_isspace(d.text->str[d.text->len - 1]))
        g_string_truncate(d.text, d.text->len - 1);
    PangoContext *ctx = pango_font_map_create_context(pango_cairo_font_map_get_default());
    pango_cairo_context_set_shape_renderer(ctx, draw_shape, NULL, NULL);
    PangoLayout *layout = pango_layout_new(ctx);
    PangoFontDescription *font = pango_font_description_from_string("sans-serif");
    pango_font_description_set_absolute_size(font, (width < 390 ? 18 : 21) * PANGO_SCALE);
    pango_layout_set_font_description(layout, font);
    pango_font_description_free(font);
    pango_layout_set_width(layout, d.width * PANGO_SCALE);
    pango_layout_set_wrap(layout, PANGO_WRAP_WORD_CHAR);
    pango_layout_set_spacing(layout, 7 * PANGO_SCALE);
    pango_layout_set_alignment(layout, PANGO_ALIGN_CENTER);
    pango_layout_set_text(layout, d.text->str, d.text->len);
    pango_layout_set_attributes(layout, d.attrs);
    int content_h = 0;
    pango_layout_get_pixel_size(layout, NULL, &content_h);
    unsigned h = (unsigned)MAX(1, content_h + 2*pad);
    unsigned limit = MIN(8192u, (12u*1024u*1024u) / width);
    if (h > limit) { d.warnings |= TOO_LONG; h = limit; }
    out->warnings = d.warnings;
    out->width = width;
    out->height = h;
    out->rgba = g_malloc0_n((size_t)width * h, 4);
    cairo_surface_t *surf = cairo_image_surface_create_for_data(out->rgba, CAIRO_FORMAT_ARGB32, width, h, 4 * width);
    cairo_t *cr = cairo_create(surf);
    if (night) cairo_set_source_rgb(cr, 0.95, 0.94, 0.92);
    else cairo_set_source_rgb(cr, 0.15, 0.145, 0.135);
    cairo_move_to(cr, pad, pad);
    pango_cairo_show_layout(cr, layout);
    cairo_surface_flush(surf);
    cairo_destroy(cr);
    cairo_surface_destroy(surf);
    /* Cairo's premultiplied native-endian ARGB to Blood straight-alpha RGBA. */
    for (size_t i = 0; i < (size_t)width * h; ++i) {
        uint32_t v;
        unsigned char *p = out->rgba + 4*i;
        memcpy(&v, p, 4);
        unsigned a = v >> 24;
        if (!a) continue;
        p[0] = (((v >> 16) & 255)*255 + a/2) / a;
        p[1] = (((v >> 8) & 255)*255 + a/2) / a;
        p[2] = ((v & 255)*255 + a/2) / a;
        p[3] = a;
    }
    pango_attr_list_unref(d.attrs);
    g_string_free(d.text, TRUE);
    g_object_unref(layout);
    g_object_unref(ctx);
    return out;
}
#endif
