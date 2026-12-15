declare module "*.css";

declare module "*.wav" {
  // Metro resolves bundled assets to a numeric asset id.
  const source: number;
  export default source;
}
