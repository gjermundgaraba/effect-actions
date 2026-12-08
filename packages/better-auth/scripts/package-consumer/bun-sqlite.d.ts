declare module "bun:sqlite" {
  export interface Database {
    readonly filename: string;
  }
}
