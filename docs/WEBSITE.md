# The company's website (hokagecoaching.com.do)

Live since 2026-12-30: <https://hokagecoaching.com.do> (also with `www`). Google
Play asks an organization account for a website of its own, with its name and a
way to get in touch.

- Source: `docs/website/`, one static page in Spanish (`index.html`, `estilo.css`),
  with `404.html` and `licencias.txt`. No scripts, cookies or requests to other
  sites. Typefaces, colours and the leaning shapes are the app's; the texts come
  from the store listing (`docs/google-play/es-419`), so change both together.
- The muscle figures are those of `react-native-body-highlighter` (MIT), inline
  so that the page can colour them. The day picker is plain CSS (`:has()`).
- `contacto@hokagecoaching.com.do` only receives: Cloudflare Email Routing
  forwards it.

## Publish a change

A push does not publish it. In the Cloudflare account that holds the domain:
Workers & Pages → `hokagecoaching` → «Create deployment» → Production → upload
the contents of `docs/website/` (a zip with `index.html` at its root, `_headers`
included) → «Save and deploy». The old version can still answer for a few
minutes.

To look at it first, any static server works: `npx serve docs/website`.

## Worth knowing

- `_headers` lets the page load only its own files. A new script, an outside
  image or an inline `style` needs a change there, or it will not work.
- Cloudflare adds its visit counter to a page unless its `Cache-Control` says
  `no-transform`, as `/` does. A new page needs that rule too (`404.html` has no
  path of its own, so it gets the counter; `_headers` blocks it). The price
  of `no-transform` is that the page travels uncompressed: 47 KB instead of 19.
- `google-site-verification` in the head of `index.html`: with it the site is
  verified in Google Search Console since 2026-12-30, with the Google login that
  will own the company's Play Console (so Google Play approves it by itself). It
  must stay in every upload: without it the site stops being verified, and Google
  Play may ask for that before it publishes the app.
  Google also offers a file (`google….html`), but Pages redirects every `.html`
  address, and its help is not clear about whether it follows that.
- The marks `<!--email_off-->` keep Cloudflare from hiding the address behind a
  script.

## Still missing

The company's legal name, address and phone, once the coach confirms them: there
is a marked place in the contact section of `index.html`. Use the ones of the
D-U-N-S record, which Google also compares with the account's. Prices and the
subscription are not mentioned.
