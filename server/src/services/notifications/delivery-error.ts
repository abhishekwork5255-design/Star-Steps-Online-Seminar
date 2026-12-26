/** The provider rejected the message itself, so sending it again cannot help. */
export class PermanentDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentDeliveryError";
  }
}

/** No answer arrived. The message may have been delivered, so it is not repeated automatically. */
export class UncertainDeliveryError extends PermanentDeliveryError {
  constructor(message: string) {
    super(message);
    this.name = "UncertainDeliveryError";
  }
}
