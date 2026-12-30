// Normalize only drive-absolute paths, preserving POSIX filenames.
export function drivePath(path) {
  if (typeof path !== "string" || !/^[a-z]:[\\/]/i.test(path)) return path;
  return path[0].toUpperCase() + path.slice(1).replaceAll("\\", "/");
}
