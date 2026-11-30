"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const Registration_js_1 = __importDefault(require("../models/Registration.js"));
const router = (0, express_1.Router)();
router.post("/", async (req, res) => {
    try {
        const { studentName, parentName, phone, email, age, grade, seminarSlot, } = req.body;
        if (!studentName || !phone || !email || !seminarSlot) {
            return res.status(400).json({
                success: false,
                message: "Student name, phone, email and seminar slot are required",
            });
        }
        const registration = await Registration_js_1.default.create({
            studentName,
            parentName,
            phone,
            email,
            age,
            grade,
            seminarSlot,
        });
        return res.status(201).json({
            success: true,
            message: "Seminar registration successful",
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
        const registrations = await Registration_js_1.default.find().sort({ createdAt: -1 });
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
