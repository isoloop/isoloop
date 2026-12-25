// The app after the update: the new version seeds from the old one.
import { listOf, seedGo, seedNew, seedOld, seedOut, type List } from './seed-topics';

const list: List = listOf([seedOld, seedNew, seedGo, seedOut]);
export default list;
