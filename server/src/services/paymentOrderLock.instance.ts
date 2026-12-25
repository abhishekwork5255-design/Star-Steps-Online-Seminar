import Registration from "../models/Registration.js";
import { createPaymentOrderLockService } from "./paymentOrderLock.service.js";

export const paymentOrderLock = createPaymentOrderLockService({
  findOneAndUpdate: async (filter, update, options) =>
    await Registration.findOneAndUpdate(filter, update, options),
  updateOne: async (filter, update) =>
    await Registration.updateOne(filter, update),
});
