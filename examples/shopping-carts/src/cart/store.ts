import { Context } from "effect";
import type { Effect } from "effect";

export interface Added {
  readonly id: number;
  readonly item: string;
}

export class CartStore extends Context.Service<
  CartStore,
  {
    readonly items: (cart: string) => Effect.Effect<readonly string[]>;
    readonly add: (cart: string, item: string) => Effect.Effect<void>;
    readonly newest: (cart: string) => Effect.Effect<number>;
    readonly addedAfter: (
      cart: string,
      id: number
    ) => Effect.Effect<readonly Added[]>;
  }
>()("shopping-carts/CartStore") {}
