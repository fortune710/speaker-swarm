# Brand assets

`BrandLogo.tsx` is the single import site for the Swarm Speaker mark and wordmark.

To swap in final logo artwork:

1. Replace the SVG paths inside `LogoMark` in `BrandLogo.tsx`.
2. Replace `apps/web/public/favicon.svg` with the matching favicon mark.
3. Keep the component API (`size`, `showWordmark`) so layout call sites stay unchanged.
