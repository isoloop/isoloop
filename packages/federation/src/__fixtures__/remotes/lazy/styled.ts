// A lazy chunk with CSS: the build emits the CSS as a file of its own, and
// the lazy import of this chunk lists it as a dependency to preload.
// oxlint-disable-next-line import/no-unassigned-import -- the CSS is the case under test
import './look.css';

export const name = 'styled';
