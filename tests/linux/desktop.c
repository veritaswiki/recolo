/* Exercise the production compositor and media gate with a fake texture sink.
 * Run only with scripts/test-linux-host.sh on a fresh, throwaway vault. */
#define _GNU_SOURCE
#include "linux_host.h"
#include <gst/gst.h>
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#if !RECOLO_LINUX_GUI
#error "Linux desktop headers required. See docs/LINUX.md."
#endif

static GMutex lock;
static GCond notified;
static unsigned wakes, releases, uploads;
static GThread *main_thread;
uint64_t blood_linux_post_event(uint64_t win, uint64_t event, uint64_t mods, int64_t a, int64_t b) {
    assert(win == 45 && event == 1 && !mods && !a && !b);
    g_mutex_lock(&lock);
    wakes++;
    g_cond_signal(&notified);
    g_mutex_unlock(&lock);
    return 1;
}
uint64_t blood_linux_image(uint64_t win, uint64_t old, const uint8_t *data, uint64_t n, uint64_t w, uint64_t h) {
    assert(main_thread == g_thread_self() && win == 45 && (!old || old == 7 || old == 8));
    assert(n == w * h * 4 && w && h);
    size_t opaque = 0;
    for (size_t i = 3; i < n; i += 4) if (data[i]) opaque++;
    assert(opaque > 25);
    uploads++;
    return old ? old : (uploads == 1 ? 7 : 8);
}
uint64_t blood_linux_image_release(uint64_t win, uint64_t texture) {
    assert(main_thread == g_thread_self() && win == 45 && (texture == 7 || texture == 8));
    releases++;
    return 1;
}

static void path_tests(const char *dir) {
    const char *good = "media/中文/检查.png";
    assert(!mkdir("media/中文", 0700));
    GdkPixbuf *sample = gdk_pixbuf_new(GDK_COLORSPACE_RGB, TRUE, 8, 120, 80);
    gdk_pixbuf_fill(sample, 0xecbb9eff);
    assert(gdk_pixbuf_save(sample, good, "png", NULL, NULL));
    g_object_unref(sample);
    assert(!link(good, "media/photo.png"));
    assert(!symlink("中文", "media/link"));
    assert(!symlink("中文/检查.png", "media/alias"));
    assert(!mkfifo("media/pipe", 0600));
    const char *invalid[] = {
        "/media/abc", "../secret", "media/../secret", "media/./photo.png",
        "media//photo.png", "media/photo.png/", "media/中文", "media/alias",
        "media/link/检查.png", "media/missing", "media/pipe", "media/back\\slash"
    };
    int fd = rl_open_media(dir, good, strlen(good));
    assert(fd >= 0);
    close(fd);
    assert(rl_open_media(dir, good, strlen(good)+1) == -1);
    for (size_t i = 0; i < G_N_ELEMENTS(invalid); ++i)
        assert(rl_open_media(dir, invalid[i], strlen(invalid[i])) == -1);
    puts("PASS  media path, symlink, FIFO, NUL and directory checks");
}

static void release_pixels(RlPixels *p) {
    g_free(p->rgba);
    g_free(p);
}
static void render_tests(const char *dir) {
    RlPixels *image = rl_render(dir, "<img src='recolo-asset://media/photo.png' />", 310, false);
    assert(!image->warnings && image->height >= 80 && image->width == 310);
    release_pixels(image);
    RlPixels *blocked = rl_render(dir, "<img src='https://example.invalid/x' alt='offline'>", 250, true);
    assert(blocked->warnings & 1);
    release_pixels(blocked);
    RlPixels *text = rl_render(dir, "<p>中文</p><pre>a\nb</pre>", 390, true);
    assert(text->height >= 3*20);
    release_pixels(text);
    RlPixels *bad = rl_render(dir, "<span data-latex='\\nonexistentRecolo'>raw TeX</span>", 260, false);
    assert((bad->warnings & 2) && bad->height > 20);
    release_pixels(bad);
    RlPixels *formula = rl_render(dir, "<div data-latex='\\sqrt{\\frac{a^2}{b}}'>sqrt</div>", 260, false);
#ifdef RECOLO_TEST_MISSING_TEX
    assert(formula->warnings == 2);
    puts("PASS  readable fallback when math components are unavailable");
#else
    assert(formula->warnings == 0 && formula->height > 56);
    /* Warm persistent MathJax worker should render 10 distinct uncached equations rapidly. */
    gint64 eq_t0 = g_get_monotonic_time();
    for (int k = 1; k <= 10; ++k) {
        char latex[64];
        g_snprintf(latex, sizeof latex, "\\sum_{i=1}^{%d} i^2 = \\frac{%d(%d+1)(2\\cdot%d+1)}{6}", k, k, k, k);
        GdkPixbuf *eq = rl_formula(latex, true, false, 480);
        assert(eq != NULL && gdk_pixbuf_get_width(eq) > 10);
        g_object_unref(eq);
    }
    double eq_ms = (g_get_monotonic_time() - eq_t0) / 1000.0;
    assert(eq_ms < 1500.0);
    printf("PASS  local image, Chinese layout, offline TeX (10 warm eqs in %.1f ms = %.2f ms/eq) and invalid formula fallback\n",
           eq_ms, eq_ms / 10.0);
#endif
    release_pixels(formula);

    /* Nested vault media path works consistently with rl_open_media. */
    RlPixels *nested = rl_render(dir, "<img src='recolo-asset://media/中文/检查.png' />", 310, false);
    assert(!nested->warnings && nested->height >= 80 && nested->width == 310);
    release_pixels(nested);

    /* Dark-mode monochrome text must have zero subpixel green/magenta color fringing. */
    RlPixels *dark_zh = rl_render(dir, "<p>第 2 题 · 月球绕地球一周需要多久？</p>", 520, true);
    assert(!dark_zh->warnings && dark_zh->height > 20);
    size_t dark_opaque = 0;
    for (size_t i = 0; i < (size_t)dark_zh->width * dark_zh->height; ++i) {
        const unsigned char *p = dark_zh->rgba + 4 * i;
        if (p[3] > 20) {
            dark_opaque++;
            int drg = abs((int)p[0] - (int)p[1]);
            int dgb = abs((int)p[1] - (int)p[2]);
            assert(drg <= 12 && dgb <= 12);
        }
    }
    assert(dark_opaque > 100);
    release_pixels(dark_zh);

    /* Rich structured HTML blocks (headings, cloze pills, type-diff, code, quote, list, table, hint, ruby, mark, hr). */
    const char *rich_html =
        "<h2>Recolo Rich Card</h2>"
        "<p>Cloze <span class='recolo-cloze recolo-cloze-active'>[hint]</span> and "
        "<span class='recolo-cloze recolo-cloze-reveal'>mitochondria</span> with "
        "<mark>highlight</mark>, <code>inline()</code>, and <ruby>漢字<rt>かんじ</rt></ruby>.</p>"
        "<hr id='answer'>"
        "<div class='recolo-type-diff'><span class='typeGood'>Pari</span><span class='typeBad'>x</span><br>"
        "<span class='typeGood'>Pari</span><span class='typeMissed'>s</span></div>"
        "<blockquote>A refined editorial blockquote with terracotta bar.</blockquote>"
        "<pre>fn main() {\n    println!(\"hello\");\n}</pre>"
        "<ol><li>First ordered item</li><li>Second item</li></ol>"
        "<ul><li>Bullet item</li></ul>"
        "<table><thead><tr><th>Term</th><th>Meaning</th></tr></thead>"
        "<tbody><tr><td>FSRS</td><td>Free Spaced Repetition Scheduler</td></tr></tbody></table>"
        "<details class='recolo-hint'><summary>Show Hint</summary><div class='recolo-hint-body'>Warm hint card.</div></details>";
    for (int dark = 0; dark <= 1; ++dark) {
        RlPixels *rich = rl_render(dir, rich_html, 720, dark != 0);
        assert(!rich->warnings && rich->width == 720 && rich->height > 400);
        release_pixels(rich);
    }
    puts("PASS  nested media image, zero dark-mode color fringing, and rich editorial block rendering");
    rl_formula_clear();
    rl_card_clear_cache();
}

static void worker_tests(const char *dir) {
    uint64_t meta[5];
    assert(!recolo_mac_surface_take_frame(meta, 5));
    assert(!recolo_mac_surface_set_vault_root(dir));
    assert(!recolo_mac_surface_attach(45, 0));
    assert(!recolo_mac_surface_sync_placement(0, 0, 0, 750, 340, 0, 1, 1));
    const char *old = "<div data-latex='\\frac{1}{2}'>old</div>";
    assert(!rl_document(1, (const uint8_t *)old, strlen(old), false));
    for (unsigned rev = 2; rev <= 100; rev++) {
        rl_place(45, 700-rev, dir);
        const char *s = rev == 100 ? "<b>当前卡片</b>" : "<p>previous</p>";
        assert(!rl_document(rev, (const uint8_t *)s, strlen(s), true));
    }
    gint64 deadline = g_get_monotonic_time() + 8*G_TIME_SPAN_SECOND;
    for (;;) {
        g_mutex_lock(&lock);
        while (!wakes) assert(g_cond_wait_until(&notified, &lock, deadline));
        wakes = 0;
        g_mutex_unlock(&lock);
        if (recolo_mac_surface_take_frame(meta, 5)) break;
    }
    assert(meta[0] == 100 && meta[1] == 600 && meta[2] && meta[3] == 7 && !meta[4]);
    assert(uploads == 1 && !recolo_mac_surface_take_frame(meta, 5));
    puts("PASS  latest of 100 updates, one upload on the UI thread");
    uint64_t pair[9] = {0};
    const char *answer = "<p>answer</p>";
    recolo_mac_surface_prepare(17, (const uint8_t *)answer, strlen(answer));
    assert(!recolo_mac_surface_take_frame(pair, 9));
    recolo_mac_surface_prepare(100, (const uint8_t *)answer, strlen(answer));
    deadline = g_get_monotonic_time() + 4*G_TIME_SPAN_SECOND;
    while (!recolo_mac_surface_take_frame(pair, 9)) {
        assert(g_get_monotonic_time() < deadline);
        g_usleep(1000);
    }
    assert(pair[0] == 100 && pair[3] == 7 && pair[7] == 8 && uploads == 2);
    assert(!rl_document(101, (const uint8_t *)answer, strlen(answer), true));
    assert(recolo_mac_surface_take_frame(pair, 9) == 1);
    assert(pair[0] == 101 && pair[3] == 8 && pair[7] == 7 && uploads == 2);
    // A different theme and a resized surface both cancel the old pair.
    assert(!rl_document(102, (const uint8_t *)answer, strlen(answer), false));
    rl_place(45, 700.0f, dir);
    deadline = g_get_monotonic_time() + 4*G_TIME_SPAN_SECOND;
    while (!recolo_mac_surface_take_frame(pair, 9)) {
        assert(g_get_monotonic_time() < deadline);
        g_usleep(1000);
    }
    assert(pair[0] == 102 && pair[1] == 700 && pair[7] == 0 && uploads == 3);
    recolo_mac_surface_dispose();
    assert(releases == 2 && !recolo_mac_surface_take_frame(meta, 5));
    puts("PASS  revision-fenced secondary face, no upload on flip, resize/theme invalidation, both handles released");
}

static GMutex audio_lock;
static gint64 first_sample;
static guint64 rendered_ns;
static unsigned rendered;

void rl_test_handoff(GstElement *sink, GstBuffer *buffer, GstPad *pad, gpointer data) {
    (void)sink; (void)pad; (void)data;
    g_mutex_lock(&audio_lock);
    if (!rendered++) first_sample = g_get_monotonic_time();
    if (GST_BUFFER_DURATION_IS_VALID(buffer)) rendered_ns += GST_BUFFER_DURATION(buffer);
    g_mutex_unlock(&audio_lock);
}

static double duration(const char *dir, const char *file, float rate, int expected) {
    g_mutex_lock(&audio_lock);
    first_sample = rendered_ns = rendered = 0;
    g_mutex_unlock(&audio_lock);
    gint64 start = g_get_monotonic_time();
    assert(!rl_play(dir, (const uint8_t *)file, strlen(file), rate));
    // Simulate the 140 ms desktop poll cadence instead of continuous polling.
    if (rate != 1.0f) g_usleep(140000);
    const gint64 end = start + 8 * G_TIME_SPAN_SECOND;
    while (rl_audio_state() == RECOLO_AUDIO_PLAYING && g_get_monotonic_time() < end)
        g_usleep(10000);
    assert(rl_audio_state() == expected);
    if (expected == RECOLO_AUDIO_FAILED) return 0;
    gint64 end_at = g_get_monotonic_time();
    g_mutex_lock(&audio_lock);
    assert(first_sample >= start);
    double seconds = (end_at - first_sample) / (double)G_TIME_SPAN_SECOND;
    double content = rendered_ns / (double)GST_SECOND;
    printf("%s %.1fx startup=%.3fs elapsed=%.3fs rendered=%.3fs blocks=%u\n", file, rate,
           (first_sample - start) / (double)G_TIME_SPAN_SECOND, seconds, content, rendered);
    fflush(stdout);
    // Scaletempo alignment and codec padding can shift output by a few blocks.
    if (rate == 1.0f) assert(content > 1.70 && content < 1.90);
    else assert(content > 1.10 && content < 1.27);
    g_mutex_unlock(&audio_lock);
    return seconds;
}

static void cancel_audio(const char *dir) {
    const char *file = "media/check.wav";
    rl_place(45, 700.0f, dir);
    g_mutex_lock(&lock);
    wakes = 0;
    g_mutex_unlock(&lock);
    g_mutex_lock(&audio_lock);
    rendered = 0;
    g_mutex_unlock(&audio_lock);
    assert(!rl_play(dir, (const uint8_t *)file, strlen(file), 1.5f));
    gint64 end = g_get_monotonic_time() + 4 * G_TIME_SPAN_SECOND;
    g_mutex_lock(&lock);
    while (!wakes) assert(g_cond_wait_until(&notified, &lock, end));
    g_mutex_unlock(&lock);
    g_usleep(140000);
    rl_stop();
    assert(rl_audio_state() == RECOLO_AUDIO_IDLE);
    g_mutex_lock(&audio_lock);
    assert(!rendered);
    g_mutex_unlock(&audio_lock);

    assert(!rl_play(dir, (const uint8_t *)file, strlen(file), 1.5f));
    end = g_get_monotonic_time() + 4 * G_TIME_SPAN_SECOND;
    unsigned count = 0;
    while (!count) {
        assert(rl_audio_state() == RECOLO_AUDIO_PLAYING && g_get_monotonic_time() < end);
        g_usleep(10000);
        g_mutex_lock(&audio_lock);
        count = rendered;
        g_mutex_unlock(&audio_lock);
    }
    rl_stop();
    g_mutex_lock(&audio_lock);
    count = rendered;
    g_mutex_unlock(&audio_lock);
    g_usleep(140000);
    assert(rl_audio_state() == RECOLO_AUDIO_IDLE);
    g_mutex_lock(&audio_lock);
    assert(rendered == count);
    g_mutex_unlock(&audio_lock);
    rl_dispose();
    puts("PASS  preroll wakes UI, cancelling before or during playback prevents further samples");
}

static void audio_formats(const char *dir) {
    const char *files[] = { "media/check.mp3", "media/check.m4a", "media/check.wav",
                            "media/check.flac", "media/check.opus" };
    for (size_t i = 0; i < G_N_ELEMENTS(files); ++i) {
        double normal = duration(dir, files[i], 1.0f, RECOLO_AUDIO_IDLE);
        double fast = duration(dir, files[i], 1.5f, RECOLO_AUDIO_IDLE);
        // A seek acknowledged by the demuxer does not establish that the
        // sink actually played faster. Compare synchronous sink wall times.
        printf("audio %s 1x %.3fs 1.5x %.3fs\n", files[i], normal, fast);
        fflush(stdout);
        assert(normal > 1.65 && fast > 0.96 && fast < 1.56 && fast < normal * 0.87);
    }
    duration(dir, "media/broken.wav", 1.0f, RECOLO_AUDIO_FAILED);
    rl_stop();
    assert(rl_audio_state() == RECOLO_AUDIO_IDLE);
    puts("PASS  five formats to a silent sink at both speeds and corrupt audio rejection");
    cancel_audio(dir);
}

int main(int argc, char **argv) {
    assert((argc == 2 || argc == 3) && !chdir(argv[1]));
    main_thread = g_thread_self();
    assert(recolo_mac_surface_desktop_init(1) == 1);
    path_tests(argv[1]);
    render_tests(argv[1]);
    worker_tests(argv[1]);
    const char *wav = "media/tone.wav";
    assert(!rl_play(argv[1], (const uint8_t *)wav, strlen(wav), 1));
    gint64 until = g_get_monotonic_time() + 5*G_TIME_SPAN_SECOND;
    while (rl_audio_state() == RECOLO_AUDIO_PLAYING && g_get_monotonic_time() < until) g_usleep(10000);
    assert(rl_audio_state() == RECOLO_AUDIO_IDLE);
    assert(rl_play(argv[1], (const uint8_t *)"media/alias", 11, 1) == RECOLO_PLAT_ERR_IO);
    rl_stop();
    puts("PASS  PCM decode to a silent GStreamer sink, completion and invalid source");
    if (argc == 3 && !strcmp(argv[2], "--audio")) audio_formats(argv[1]);
}
