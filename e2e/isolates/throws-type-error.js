// Served with CORS headers, it loads and then throws a TypeError while it
// evaluates, as a failed fetch would: the crash still has no CORS hint (#652).
throw new TypeError("Cannot read properties of null (reading 'x')");
