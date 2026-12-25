import StudentLifecycleLock from "../../models/StudentLifecycleLock.js";
import { createStudentLifecycleLockService } from "./student-lifecycle-lock.service.js";

export const studentLifecycleLock = createStudentLifecycleLockService({
  findOneAndUpdate: async (filter, update, options) => {
    // Exclusivity depends on the unique index; init() resolves once it exists.
    await StudentLifecycleLock.init();
    return await StudentLifecycleLock.findOneAndUpdate(filter, update, options);
  },
  updateOne: async (filter, update) =>
    await StudentLifecycleLock.updateOne(filter, update),
  deleteOne: async (filter) => await StudentLifecycleLock.deleteOne(filter),
});
