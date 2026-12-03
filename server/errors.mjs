// Route handlers throw httpError(status, message); the server turns it into a
// JSON body and keeps the process alive.
export function httpError(status, message, extra) {
  return Object.assign(new Error(message), { status, extra })
}
