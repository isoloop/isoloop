// Imported by both `a` and `b`, so the build splits it into a chunk of its
// own, and each lazy import of `a` or `b` has a dependency to preload.
export const shared = (name: string): string => `${name}:shared`;
