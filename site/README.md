# Recolo public presentation site

This is a standalone, static, public product site. It does not contain or deploy the local Web gateway, a native binary, learning data, database, credentials, or model weights.

- `public/index.html` is the English default. Chinese is at `/zh/`. Language links are explicit; browser language does not override the root.
- User-facing installation, learning and backup instructions are in `/guide/` (and `/zh/guide/`).
- Architecture, CI status and source links appear in `/developers/` (and `/zh/developers/`), not before the user workflow.
- Edit `build.py` to update paired content, then run `python3 site/build.py` at the repository root. Review changes and run `python3 site/check.py`.
- Screenshots live in `public/assets/` as `decks-{en,zh}` and `statistics-{en,zh}`, each with a `-phone` variant. English pages use the English interface and English deck names; Chinese pages use the Chinese ones. All are captures of the local Web source preview with synthetic data, compressed as WebP. The card demonstration is illustrative and stores no data. The icon is copied from `assets/icons/Recolo.svg`.

Hosting: the Cloudflare static-assets-only Worker `recolo-wiki-site`; domain `recolo.wiki` and `www.recolo.wiki`. Upload the contents of `site/public/` only. Never upload `apps/web`, local learning data, binaries, or repository internals.
