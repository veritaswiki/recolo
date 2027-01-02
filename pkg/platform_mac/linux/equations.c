#include "linux_host.h"
#if RECOLO_LINUX_GUI

#include <gio/gio.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

/* MathJax's base/AMS TeX parser emits SVG paths via a single persistent
 * sandboxed Node worker process (length-prefixed framing over stdin/stdout).
 * No browser, network loader, HTML extension, autoload, shell interpolation,
 * or evaluation of user text. */
#ifndef RECOLO_NODE_BIN
#define RECOLO_NODE_BIN "/usr/bin/node"
#endif
#ifndef RECOLO_MATHJAX_ROOT
#define RECOLO_MATHJAX_ROOT "/usr/share/nodejs/mathjax-full/js"
#endif

static const char worker_script[] =
    "const load=x=>require(process.argv[1]+'/'+x+'.js');"
    "const {mathjax}=load('mathjax'),{TeX}=load('input/tex'),{SVG}=load('output/svg');"
    "load('input/tex/ams/AmsConfiguration');"
    "const a=load('adaptors/liteAdaptor').liteAdaptor();"
    "load('handlers/html').RegisterHTMLHandler(a);"
    "const m=mathjax.document('',{InputJax:new TeX({packages:['base','ams'],"
    "maxBuffer:16384,maxMacros:1000}),OutputJax:new SVG({fontCache:'none'})});"
    "let buf=Buffer.alloc(0);"
    "function drain(){"
    "for(;;){"
    "const nl=buf.indexOf(10);if(nl<0)return;"
    "const hdr=buf.subarray(0,nl).toString('ascii').split(' ');"
    "const len=parseInt(hdr[2],10);"
    "if(!Number.isFinite(len)||len<0||len>16384)process.exit(1);"
    "if(buf.length<nl+1+len)return;"
    "const input=buf.subarray(nl+1,nl+1+len).toString('utf8');"
    "buf=buf.subarray(nl+1+len);"
    "let out='';"
    "try{"
    "const disp=hdr[0]==='1';"
    "const n=m.convert(input,{display:disp});"
    "const svg=a.firstChild(n),ex=disp?12:10;"
    "let ok=!!svg;"
    "if(ok){for(const k of ['width','height']){"
    "const v=parseFloat(a.getAttribute(svg,k));"
    "if(!Number.isFinite(v)||v<=0||v>1500){ok=false;break;}"
    "a.setAttribute(svg,k,Math.ceil(v*ex)+'px');}}"
    "if(ok){const raw=a.outerHTML(svg).replaceAll('currentColor',hdr[1]);"
    "if(raw.length>0&&raw.length<=2048000&&!raw.includes('data-mjx-error')"
    "&&!raw.includes('href=')&&!raw.includes('<image'))out=raw;}"
    "}catch(_){}finally{try{m.clear();}catch(_){}}"
    "const b=Buffer.from(out,'utf8');"
    "process.stdout.write(b.length+'\\n');"
    "if(b.length)process.stdout.write(b);}}"
    "process.stdin.on('data',c=>{buf=Buffer.concat([buf,c]);drain();});"
    "process.stdin.on('end',()=>process.exit(0));";

static GSubprocess *g_worker = NULL;

static void worker_shutdown(void) {
    if (!g_worker) return;
    GOutputStream *in = g_subprocess_get_stdin_pipe(g_worker);
    if (in) g_output_stream_close(in, NULL, NULL);
    g_subprocess_force_exit(g_worker);
    g_subprocess_wait(g_worker, NULL, NULL);
    g_clear_object(&g_worker);
}

static bool worker_ensure(void) {
    if (g_worker) {
        if (g_subprocess_get_identifier(g_worker) != NULL) return true;
        worker_shutdown();
    }
    const char *env_mj = g_getenv("RECOLO_MATHJAX_ROOT");
    const bool use_env_mj = env_mj && env_mj[0] == '/';
    const char *mj_root = use_env_mj ? env_mj : RECOLO_MATHJAX_ROOT;
    char *mj_entry = g_build_filename(mj_root, "mathjax.js", NULL);
    bool mj_ok = g_file_test(mj_entry, G_FILE_TEST_IS_REGULAR);
    g_free(mj_entry);
    if (!mj_ok && use_env_mj) {
        mj_root = RECOLO_MATHJAX_ROOT;
        mj_ok = g_file_test(RECOLO_MATHJAX_ROOT "/mathjax.js", G_FILE_TEST_IS_REGULAR);
    }
    if (!mj_ok) return false;

    const char *env_node = g_getenv("RECOLO_NODE_BIN");
    const bool use_env_node = env_node && env_node[0] == '/';
    const char *node_bin = use_env_node ? env_node : RECOLO_NODE_BIN;
    bool node_ok = g_file_test(node_bin, G_FILE_TEST_IS_EXECUTABLE);
    if (!node_ok && use_env_node) {
        node_bin = RECOLO_NODE_BIN;
        node_ok = g_file_test(RECOLO_NODE_BIN, G_FILE_TEST_IS_EXECUTABLE);
    }
    if (!node_ok) return false;

    GSubprocessLauncher *l = g_subprocess_launcher_new(
        G_SUBPROCESS_FLAGS_STDIN_PIPE | G_SUBPROCESS_FLAGS_STDOUT_PIPE | G_SUBPROCESS_FLAGS_STDERR_SILENCE);
    g_subprocess_launcher_set_cwd(l, "/");
    char *env[] = {"PATH=/usr/bin:/bin", "LANG=C.UTF-8", NULL};
    g_subprocess_launcher_set_environ(l, env);
    g_worker = g_subprocess_launcher_spawn(
        l, NULL, node_bin, "--max-old-space-size=96", "--no-addons",
        "-e", worker_script, mj_root, NULL);
    g_object_unref(l);
    return g_worker != NULL;
}

typedef struct {
    GMainLoop *loop;
    GCancellable *cancel;
    GInputStream *out;
    GByteArray *buf;
    guint8 chunk[16384];
    bool header_done;
    size_t body_offset;
    size_t expected_len;
    bool failed;
    bool timed_out;
} WorkerCall;

static void read_next_chunk(WorkerCall *call);

static void on_read_chunk(GObject *src, GAsyncResult *res, gpointer data) {
    WorkerCall *call = data;
    gssize n = g_input_stream_read_finish(G_INPUT_STREAM(src), res, NULL);
    if (n <= 0) {
        call->failed = true;
        g_main_loop_quit(call->loop);
        return;
    }
    g_byte_array_append(call->buf, call->chunk, (guint)n);
    if (!call->header_done) {
        const guint8 *nl = memchr(call->buf->data, '\n', call->buf->len);
        if (nl) {
            size_t hlen = (size_t)(nl - call->buf->data);
            if (hlen == 0 || hlen > 16) {
                call->failed = true;
                g_main_loop_quit(call->loop);
                return;
            }
            char tmp[24];
            memcpy(tmp, call->buf->data, hlen);
            tmp[hlen] = '\0';
            char *end = NULL;
            unsigned long v = strtoul(tmp, &end, 10);
            if (!end || *end != '\0' || v > 2048000ul) {
                call->failed = true;
                g_main_loop_quit(call->loop);
                return;
            }
            call->header_done = true;
            call->body_offset = hlen + 1;
            call->expected_len = (size_t)v;
        } else if (call->buf->len > 32) {
            call->failed = true;
            g_main_loop_quit(call->loop);
            return;
        }
    }
    if (call->header_done && call->buf->len >= call->body_offset + call->expected_len) {
        g_main_loop_quit(call->loop);
        return;
    }
    read_next_chunk(call);
}

static void read_next_chunk(WorkerCall *call) {
    size_t want = sizeof call->chunk;
    if (call->header_done) {
        size_t total = call->body_offset + call->expected_len;
        if (call->buf->len >= total) {
            g_main_loop_quit(call->loop);
            return;
        }
        size_t rem = total - call->buf->len;
        if (rem < want) want = rem;
    }
    g_input_stream_read_async(call->out, call->chunk, want, G_PRIORITY_DEFAULT,
                              call->cancel, on_read_chunk, call);
}

static void on_write_done(GObject *src, GAsyncResult *res, gpointer data) {
    WorkerCall *call = data;
    gsize written = 0;
    if (!g_output_stream_write_all_finish(G_OUTPUT_STREAM(src), res, &written, NULL)) {
        call->failed = true;
        g_main_loop_quit(call->loop);
        return;
    }
    read_next_chunk(call);
}

static gboolean on_timeout(gpointer data) {
    WorkerCall *call = data;
    call->timed_out = true;
    call->failed = true;
    g_cancellable_cancel(call->cancel);
    if (g_worker) g_subprocess_force_exit(g_worker);
    return G_SOURCE_REMOVE;
}

static GBytes *evaluate(const char *latex, bool display, bool night) {
    size_t latex_len = strlen(latex);
    if (!worker_ensure()) return NULL;
    /* Canonical Unified Design Tokens: Dark ink #faf9f5, Light ink #141413. */
    const char *color = night ? "#faf9f5" : "#141413";
    char header[64];
    int hlen = g_snprintf(header, sizeof header, "%d %s %zu\n", display ? 1 : 0, color, latex_len);
    if (hlen <= 0 || (size_t)hlen >= sizeof header) return NULL;
    size_t req_len = (size_t)hlen + latex_len;
    guint8 *req = g_malloc(req_len);
    memcpy(req, header, (size_t)hlen);
    memcpy(req + hlen, latex, latex_len);

    GMainContext *context = g_main_context_new();
    g_main_context_push_thread_default(context);
    WorkerCall call = {
        .loop = g_main_loop_new(context, FALSE),
        .cancel = g_cancellable_new(),
        .out = g_subprocess_get_stdout_pipe(g_worker),
        .buf = g_byte_array_sized_new(4096),
    };
    GSource *timer = g_timeout_source_new(2500);
    g_source_set_callback(timer, on_timeout, &call, NULL);
    g_source_attach(timer, context);
    GOutputStream *in = g_subprocess_get_stdin_pipe(g_worker);
    g_output_stream_write_all_async(in, req, req_len, G_PRIORITY_DEFAULT,
                                    call.cancel, on_write_done, &call);
    g_main_loop_run(call.loop);
    g_source_destroy(timer);
    g_source_unref(timer);
    g_free(req);
    g_main_loop_unref(call.loop);
    g_main_context_pop_thread_default(context);
    g_main_context_unref(context);
    g_object_unref(call.cancel);

    GBytes *result = NULL;
    if (call.failed || call.timed_out || !call.header_done) {
        worker_shutdown();
    } else if (call.expected_len > 0 && call.buf->len >= call.body_offset + call.expected_len) {
        result = g_bytes_new(call.buf->data + call.body_offset, call.expected_len);
    }
    g_byte_array_unref(call.buf);
    return result;
}

/* Bounded 256-entry LRU cache of immutable vector SVGs (re-rasterized cleanly per pane width). */
#define RL_EQ_CACHE_MAX 256u

typedef struct EqNode {
    char *key;
    GBytes *svg;
    struct EqNode *prev;
    struct EqNode *next;
} EqNode;

static GHashTable *cache = NULL;
static EqNode *lru_head = NULL;
static EqNode *lru_tail = NULL;

static void lru_unlink(EqNode *n) {
    if (n->prev) n->prev->next = n->next;
    else lru_head = n->next;
    if (n->next) n->next->prev = n->prev;
    else lru_tail = n->prev;
    n->prev = n->next = NULL;
}

static void lru_push_front(EqNode *n) {
    n->prev = NULL;
    n->next = lru_head;
    if (lru_head) lru_head->prev = n;
    else lru_tail = n;
    lru_head = n;
}

static void eq_node_free(gpointer p) {
    EqNode *n = p;
    if (!n) return;
    g_free(n->key);
    if (n->svg) g_bytes_unref(n->svg);
    g_free(n);
}

void rl_formula_clear(void) {
    worker_shutdown();
    g_clear_pointer(&cache, g_hash_table_unref);
    lru_head = lru_tail = NULL;
}

bool rl_formula_is_cached(const char *latex, bool display, bool night) {
    if (!cache || !latex || !*latex) return false;
    char *key = g_strdup_printf("%d%d%s", display ? 1 : 0, night ? 1 : 0, latex);
    bool hit = g_hash_table_contains(cache, key);
    g_free(key);
    return hit;
}

static void fit(GdkPixbufLoader *loader, int w, int h, gpointer ctx) {
    int max_width = GPOINTER_TO_INT(ctx);
    double ratio = fmin(1, fmin((double)max_width / MAX(w, 1), 680.0 / MAX(h, 1)));
    gdk_pixbuf_loader_set_size(loader, MAX(1, (int)(w * ratio)), MAX(1, (int)(h * ratio)));
}

GdkPixbuf *rl_formula(const char *latex, bool display, bool night, unsigned limit) {
    if (!latex || !*latex || strlen(latex) > 4096) return NULL;
    if (!cache) cache = g_hash_table_new_full(g_str_hash, g_str_equal, NULL, eq_node_free);
    char *key = g_strdup_printf("%d%d%s", display ? 1 : 0, night ? 1 : 0, latex);
    EqNode *node = g_hash_table_lookup(cache, key);
    GBytes *svg = NULL;
    if (node) {
        g_free(key);
        if (node != lru_head) {
            lru_unlink(node);
            lru_push_front(node);
        }
        svg = node->svg;
    } else {
        svg = evaluate(latex, display, night);
        if (!svg) {
            g_free(key);
            return NULL;
        }
        if (g_hash_table_size(cache) >= RL_EQ_CACHE_MAX && lru_tail) {
            EqNode *victim = lru_tail;
            lru_unlink(victim);
            g_hash_table_remove(cache, victim->key);
        }
        node = g_new0(EqNode, 1);
        node->key = key;
        node->svg = svg;
        lru_push_front(node);
        g_hash_table_insert(cache, node->key, node);
    }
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
