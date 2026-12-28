#include "linux_host.h"
#if RECOLO_LINUX_GUI

#include <gio/gio.h>
#include <math.h>

/* MathJax's base/AMS TeX parser emits paths. No browser, network loader, HTML
 * extension, autoload, shell interpolation, or evaluation of the user's text.
 * The optional distribution module is loaded from a trusted installation path. */
#ifndef RECOLO_NODE_BIN
#define RECOLO_NODE_BIN "/usr/bin/node"
#endif
#ifndef RECOLO_MATHJAX_ROOT
#define RECOLO_MATHJAX_ROOT "/usr/share/nodejs/mathjax-full/js"
#endif
static const char typesetter[] =
    "const load=x=>require(process.argv[1]+'/'+x+'.js');"
    "const {mathjax}=load('mathjax'),{TeX}=load('input/tex'),{SVG}=load('output/svg');"
    "load('input/tex/ams/AmsConfiguration');"
    "const a=load('adaptors/liteAdaptor').liteAdaptor();"
    "load('handlers/html').RegisterHTMLHandler(a);"
    "const m=mathjax.document('',{InputJax:new TeX({packages:['base','ams'],"
    "maxBuffer:16384,maxMacros:1000}),OutputJax:new SVG({fontCache:'none'})});"
    "const input=require('node:fs').readFileSync(0,'utf8');"
    "const n=m.convert(input,{display:process.argv[2]==='1'});"
    "const svg=a.firstChild(n),ex=process.argv[2]==='1'?12:10;"
    "for(const k of ['width','height']){let v=parseFloat(a.getAttribute(svg,k));"
    "if(!Number.isFinite(v)||v<=0||v>1500)process.exit(1);a.setAttribute(svg,k,Math.ceil(v*ex)+'px')}"
    "const out=a.outerHTML(svg).replaceAll('currentColor',process.argv[3]);"
    "if(out.length>2048000||out.includes('data-mjx-error')||out.includes('href=')||out.includes('<image'))process.exit(1);"
    "process.stdout.write(out);";

typedef struct { GMainLoop *loop; GBytes *out; } FormulaCall;
static void completed(GObject *obj, GAsyncResult *result, gpointer data) {
    FormulaCall *call = data;
    g_subprocess_communicate_finish(G_SUBPROCESS(obj), result, &call->out, NULL, NULL);
    g_main_loop_quit(call->loop);
}
static gboolean expired(gpointer obj) {
    g_subprocess_force_exit(G_SUBPROCESS(obj));
    return G_SOURCE_REMOVE;
}

static GBytes *evaluate(const char *latex, bool display, bool night) {
    if (!g_file_test(RECOLO_MATHJAX_ROOT "/mathjax.js", G_FILE_TEST_IS_REGULAR)) return NULL;
    if (!g_file_test(RECOLO_NODE_BIN, G_FILE_TEST_IS_EXECUTABLE)) return NULL;
    GSubprocessLauncher *l = g_subprocess_launcher_new(G_SUBPROCESS_FLAGS_STDIN_PIPE |
        G_SUBPROCESS_FLAGS_STDOUT_PIPE | G_SUBPROCESS_FLAGS_STDERR_SILENCE);
    g_subprocess_launcher_set_cwd(l, "/");
    char *env[] = {"PATH=/usr/bin:/bin", "LANG=C.UTF-8", NULL};
    g_subprocess_launcher_set_environ(l, env);
    GSubprocess *proc = g_subprocess_launcher_spawn(l, NULL, RECOLO_NODE_BIN, "--max-old-space-size=96",
        "--no-addons", "-e", typesetter, RECOLO_MATHJAX_ROOT, display ? "1" : "0",
        night ? "#f4f2ef" : "#272522", NULL);
    g_object_unref(l);
    if (!proc) return NULL;
    GMainContext *context = g_main_context_new();
    g_main_context_push_thread_default(context);
    FormulaCall call = { .loop = g_main_loop_new(context, FALSE) };
    GSource *timer = g_timeout_source_new(2500);
    g_source_set_callback(timer, expired, proc, NULL);
    g_source_attach(timer, context);
    GBytes *input = g_bytes_new_static(latex, strlen(latex));
    g_subprocess_communicate_async(proc, input, NULL, completed, &call);
    g_main_loop_run(call.loop);
    g_source_destroy(timer);
    g_source_unref(timer);
    g_bytes_unref(input);
    g_main_loop_unref(call.loop);
    g_main_context_pop_thread_default(context);
    g_main_context_unref(context);
    if (!g_subprocess_wait_check(proc, NULL, NULL)) g_clear_pointer(&call.out, g_bytes_unref);
    g_object_unref(proc);
    return call.out;
}

/* Cache immutable vector results, not a stale bitmap sized for an old pane. */
static GHashTable *cache;
void rl_formula_clear(void) {
    g_clear_pointer(&cache, g_hash_table_unref);
}
static void fit(GdkPixbufLoader *loader, int w, int h, gpointer ctx) {
    int max_width = GPOINTER_TO_INT(ctx);
    double ratio = fmin(1, fmin((double)max_width / MAX(w, 1), 680.0 / MAX(h, 1)));
    gdk_pixbuf_loader_set_size(loader, MAX(1, (int)(w * ratio)), MAX(1, (int)(h * ratio)));
}
GdkPixbuf *rl_formula(const char *latex, bool display, bool night, unsigned limit) {
    if (!latex || !*latex || strlen(latex) > 4096) return NULL;
    if (!cache) cache = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, (GDestroyNotify)g_bytes_unref);
    char *key = g_strdup_printf("%d%d%s", display, night, latex);
    GBytes *svg = g_hash_table_lookup(cache, key);
    if (!svg) {
        svg = evaluate(latex, display, night);
        if (!svg) { g_free(key); return NULL; }
        if (g_hash_table_size(cache) >= 16) g_hash_table_remove_all(cache);
        g_hash_table_insert(cache, key, svg);
    } else g_free(key);
    GdkPixbufLoader *loader = gdk_pixbuf_loader_new_with_type("svg", NULL);
    if (!loader) return NULL;
    g_signal_connect(loader, "size-prepared", G_CALLBACK(fit), GINT_TO_POINTER((int)limit));
    gsize n;
    const unsigned char *bytes = g_bytes_get_data(svg, &n);
    bool ok = gdk_pixbuf_loader_write(loader, bytes, n, NULL);
    GdkPixbuf *pix = gdk_pixbuf_loader_close(loader, NULL) && ok ? gdk_pixbuf_loader_get_pixbuf(loader) : NULL;
    if (pix) g_object_ref(pix);
    g_object_unref(loader);
    return pix;
}
#endif
