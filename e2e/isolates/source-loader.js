// A loader module for a test source scheme (ADR 0027): `load(rest, data)`
// gives an isolate that does nothing, so the devtools suite can show where a
// scheme isolate came from.

export default {
  /** @param {string} _rest @param {unknown} _data */
  load(_rest, _data) {
    return { default: { start() {} } };
  },
};
