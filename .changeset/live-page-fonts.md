---
'@wdio/devtools-app': patch
'@wdio/devtools-backend': patch
---

The page a live run replays shows the site's own fonts and icon fonts. A browser refuses a font from another site that sends no CORS headers, so headings fell back to another typeface and icons went missing. The dashboard's server now reads the page's stylesheets and fonts for it, without cookies, and an address on your machine or network only while the run tests a site there; what it cannot read is loaded from the site as before. Images named by a plain string in `image-set()` load, and a stylesheet link with an `integrity` hash keeps its styles, in live and trace mode alike.
