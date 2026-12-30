// Shared by the application manager and the infrastructure client.
export class ImportBusyError extends Error {
  constructor() {
    super('An import is already running on this client')
    this.name = 'ImportBusyError'
  }
}
