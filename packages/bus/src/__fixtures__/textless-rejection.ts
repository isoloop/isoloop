// Contracts whose module leaves a rejection unhandled, with a value that has no
// text: a revoked `Proxy`, on which `instanceof` throws too.
import list from './contracts';

const { proxy, revoke } = Proxy.revocable({}, {});
revoke();
const thrown: unknown = proxy;
void (async () => {
  await Promise.resolve();
  throw thrown;
})();

export default list;
