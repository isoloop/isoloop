// Served with CORS headers, it loads and then throws while it evaluates: the
// crash names the thrown error, with no CORS hint (#652).
throw new Error('boom');
