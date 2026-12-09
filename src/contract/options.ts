export type Known<O, Keys> = {
  readonly [
    K in Exclude<
      O extends unknown ? keyof O : never,
      keyof Keys
    > as string extends K ? never : number extends K ? never : K
  ]?: never;
};

export type OptionalUnless<O, Given> = {} extends O
  ? [options?: Given]
  : [options: Given];
