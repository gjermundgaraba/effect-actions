// Why: Better Auth's declarations import `bun:sqlite` without depending on Bun's types.
declare module "bun:sqlite" {
  export interface Database {
    readonly filename: string;
  }
}
