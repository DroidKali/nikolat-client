/* tslint:disable */
/* eslint-disable */

/**
 * Benchmark: verify N candidate states against nonce data.
 * Returns the number of candidates checked (for timing).
 */
export function bench_verify(key_hex: bigint, uid: number, num_nonces: number, num_odd: number, num_even: number): bigint;

/**
 * mfkey32: recover key from two auth sessions
 */
export function mfkey32(uid: number, nt: number, nr0: number, ar0: number, nr1: number, ar1: number): bigint;

/**
 * PRNG successor (for JS interop)
 */
export function prng_succ(x: number, n: number): number;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly bench_verify: (a: bigint, b: number, c: number, d: number, e: number) => bigint;
    readonly mfkey32: (a: number, b: number, c: number, d: number, e: number, f: number) => bigint;
    readonly prng_succ: (a: number, b: number) => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
