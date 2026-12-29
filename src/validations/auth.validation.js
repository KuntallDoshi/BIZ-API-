// src/validations/auth.validation.js
const Joi = require('joi');

const mobileLogin = Joi.object({
    // FIX: Changed "phone" to "phoneNumber" to match the old API
    phoneNumber: Joi.string().min(10).max(15).required().messages({
        'string.empty': 'Phone number is required',
        'any.required': 'Phone number is required'
    }),
    password: Joi.string().required(),
    
    // 🚀 THE FIX: Tell Joi validation to accept the deviceSims array from Flutter!
    deviceSims: Joi.array().items(Joi.string().allow('', null)).optional(),
    
    // Fallbacks just in case older app versions send these instead:
    PhoneNo: Joi.string().optional(),
    Password: Joi.string().optional(),
    phone: Joi.string().optional()
});

const addO2O = Joi.object({
    toMemberId: Joi.number().required().messages({
        'any.required': 'Please select a member to have an O2O with.'
    }),
    o2oDate: Joi.date().iso().required().messages({
        'any.required': 'Please select the date of the O2O meeting.'
    })
});

const addBusinessOrReferral = Joi.object({
    toMemberId: Joi.number().required().messages({
        'any.required': 'Please select a member.'
    }),
    businessType: Joi.string().valid('Business', 'Referral').required(),
    amount: Joi.number().allow(0, null), 
    transactionDate: Joi.date().iso().required(),
    referralName: Joi.string().allow('', null),
    referralMobile: Joi.string().allow('', null)
});

module.exports = {
    mobileLogin,
    addO2O,
    addBusinessOrReferral
};