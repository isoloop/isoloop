/*
 * `@isoloop/federation/loader`, the worker side (ADR 0027, points 5 to 9):
 * `defineMfLoader` for the app's loader entry, and `createRemoteLoader`, the
 * package's own interface over `@module-federation/runtime`.
 */
export {
  createRemoteLoader,
  type RemoteLoader,
  type RemoteLoaderOptions,
  type SharedModule,
  type SharedModules,
} from './remote/remote-loader';
export { defineMfLoader, type MfLoader, type MfLoaderOptions } from './remote/mf-loader';
export type { MfRemote, MfRemotes } from './remote/remotes';
