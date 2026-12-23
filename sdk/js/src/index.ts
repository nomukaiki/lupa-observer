import { Lupa, type Options } from "./client.ts";

export { Lupa, type Options, type Properties } from "./client.ts";

let instance: Lupa | undefined;

/** Starts Lupa once per page; later calls return the same instance. */
export function init(options: Options): Lupa {
  return (instance ??= new Lupa(options));
}
