// serve.ts imports these assets with Bun's text loader.
declare module "*.css" {
  const text: string;
  export default text;
}
