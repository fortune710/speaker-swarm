# Brand assets

`BrandLogo.tsx` is the single import site for the Swarm mark and wordmark.

The mark is `apps/web/public/favicon.svg`, rendered by `LogoMark`. To change
the logo, replace that file; the sidebar, landing and join pages and the
browser tab icon all update together.

Keep the component API (`size`, `showWordmark`, `shortName`) so layout call
sites stay unchanged.
