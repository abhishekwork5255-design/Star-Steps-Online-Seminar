"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const Registration_js_1 = __importDefault(require("../models/Registration.js"));
const student_id_service_js_1 = require("../services/students/student-id.service.js");
const NotificationSettings_js_1 = __importDefault(require("../models/NotificationSettings.js"));
const NotificationLog_js_1 = __importDefault(require("../models/NotificationLog.js"));
const email_service_js_1 = require("../services/notifications/email.service.js");
const template_service_js_1 = require("../services/notifications/template.service.js");
const router = (0, express_1.Router)();
router.post("/", async (req, res) => {
    try {
        const { studentName, parentName, phone, email, age, grade, seminarName, seminarDate, seminarTime, seminarSlot, } = req.body;
        if (!studentName ||
            !phone ||
            !email ||
            !seminarName ||
            !seminarDate ||
            !seminarTime ||
            !seminarSlot) {
            return res.status(400).json({
                success: false,
                message: "Student name, phone, email and seminar slot are required",
            });
        }
        const student = await (0, student_id_service_js_1.getOrCreateStudent)(studentName, email);
        const registration = await Registration_js_1.default.create({
            student: student._id,
            studentId: student.studentId,
            studentName,
            parentName,
            phone,
            email,
            age,
            grade,
            seminarName,
            seminarDate,
            seminarTime,
            seminarSlot,
        });
        // Load notification settings
        let settings = null;
        try {
            settings = await NotificationSettings_js_1.default.findOne();
        }
        catch (error) {
            console.error("Settings load error:", error);
        }
        const variables = {
            studentId: student.studentId,
            studentName,
            parentName: parentName || "Parent",
            phone,
            email,
            age: age ?? "",
            grade: grade || "",
            seminarName,
            seminarDate,
            seminarTime,
            seminarSlot,
            registrationDate: new Date().toLocaleDateString("en-IN"),
        };
        // EMAIL NOTIFICATION
        if (settings?.emailEnabled ?? true) {
            const emailSubject = (0, template_service_js_1.renderTemplate)(settings?.emailSubject || template_service_js_1.defaultEmailSubject, variables);
            const emailHTML = (0, template_service_js_1.renderTemplate)(settings?.emailTemplate || template_service_js_1.defaultEmailTemplate, variables);
            try {
                await (0, email_service_js_1.sendEmail)({
                    to: email,
                    subject: emailSubject,
                    html: emailHTML,
                });
                await NotificationLog_js_1.default.create({
                    registrationId: registration._id,
                    studentName,
                    recipient: email,
                    channel: "email",
                    status: "sent",
                    message: emailSubject,
                    error: "",
                });
            }
            catch (error) {
                const errorMessage = error instanceof Error ? error.message : "Email sending failed";
                console.error("Email notification error:", errorMessage);
                try {
                    await NotificationLog_js_1.default.create({
                        registrationId: registration._id,
                        studentName,
                        recipient: email,
                        channel: "email",
                        status: "failed",
                        message: emailSubject,
                        error: errorMessage,
                    });
                }
                catch (logError) {
                    console.error("Email log save error:", logError);
                }
            }
        }
        return res.status(201).json({
            success: true,
            message: "Seminar registration successful",
            studentId: student.studentId,
            registration,
        });
    }
    catch (error) {
        console.error("Registration error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to complete registration",
        });
    }
});
router.get("/", async (_req, res) => {
    try {
        const registrations = await Registration_js_1.default.find().sort({
            createdAt: -1,
        });
        return res.json({
            success: true,
            count: registrations.length,
            registrations,
        });
    }
    catch {
        return res.status(500).json({
            success: false,
            message: "Unable to fetch registrations",
        });
    }
});
exports.default = router;
