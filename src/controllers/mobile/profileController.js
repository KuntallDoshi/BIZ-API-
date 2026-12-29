// src/controllers/mobile/profileController.js
const { poolPromise, sql } = require('../../config/db');
const fs = require('fs/promises');
const path = require('path');

const MAX_IMAGE_SIZE = 5 * 1024 * 1024; // 5 MB
const ALLOWED_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/pjpeg',
  'image/png',
  'application/octet-stream', // Some Flutter multipart clients use this for valid images.
]);

const PROFILE_SELECT = `
  SELECT
    MemberID AS memberID,
    MemberName AS name,
    Chapter AS chapter,
    Email AS email,
    PhoneNo AS phoneNo,
    MemberRole AS memberRole,
    MemberType AS memberType,
    City AS city,
    BusinessName AS company,
    GST AS gst,
    Address AS officeAddress,
    HomeAddress AS homeAddress,
    Category AS product,
    CONVERT(varchar(10), DOB, 23) AS birthDate,
    CONVERT(varchar(10), AnniversaryDate, 23) AS anniversaryDate,
    CONVERT(varchar(10), RegistrationDate, 23) AS registrationDate,
    CONVERT(varchar(10), RenewalDate, 23) AS renewalDate,
    Website AS websiteLink,
    UploadPath AS professionalPhotoFileName,
    CompanyLogo AS companyLogoFileName,
    FBLink AS fbLink,
    InstaLink AS instaLink,
    Goal AS businessGoal,
    Gender AS gender,
    UploadPathUpdated AS uploadPathUpdated,
    CompanyLogoUpdated AS companyLogoUpdated
  FROM tbl_MemberMaster
  WHERE MemberID = @memberId
`;

function getMemberId(req) {
  return req.user?.memberId ?? req.user?.nameid ?? req.user?.MemberID;
}

function getBodyValue(body, ...keys) {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      return body[key];
    }
  }
  return undefined;
}

function trimValue(value) {
  if (value === undefined || value === null) return value;
  return String(value).trim();
}

function normalizeWebsite(value) {
  const clean = trimValue(value);
  if (!clean) return clean;
  if (/^https?:\/\//i.test(clean)) return clean;
  return `https://${clean}`;
}

function isValidHttpUrl(value) {
  if (!value) return true;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

function isValidDateOnly(value) {
  if (!value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isFutureDate(value) {
  if (!value) return false;
  const selected = new Date(`${value}T00:00:00Z`);
  const today = new Date();
  const todayUtc = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  return selected > todayUtc;
}

function firstUploadedFile(files, fieldName) {
  const list = files?.[fieldName];
  if (!Array.isArray(list) || list.length === 0) return null;
  return list[0];
}

async function deleteUploadedFiles(files) {
  const uploaded = Object.values(files || {}).flat().filter(Boolean);
  await Promise.all(
    uploaded.map(async (file) => {
      if (!file.path) return;
      try {
        await fs.unlink(file.path);
      } catch (_) {
        // Ignore cleanup errors; never hide the real API error.
      }
    }),
  );
}

async function detectImageTypeFromBytes(file) {
  if (!file?.path) return null;

  let handle;
  try {
    handle = await fs.open(file.path, 'r');
    const buffer = Buffer.alloc(12);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);

    if (
      bytesRead >= 3 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff
    ) {
      return 'image/jpeg';
    }

    if (
      bytesRead >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    ) {
      return 'image/png';
    }

    return null;
  } catch (_) {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

async function validateImage(file, label) {
  if (!file) return null;

  if (Number(file.size || 0) > MAX_IMAGE_SIZE) {
    return `${label} must be 5 MB or smaller.`;
  }

  const mimeType = String(file.mimetype || '').toLowerCase();
  if (!ALLOWED_IMAGE_TYPES.has(mimeType)) {
    return `${label} must be JPG, JPEG, or PNG.`;
  }

  // Do not trust only filename/MIME. Verify the actual file signature.
  // This also accepts valid Flutter uploads received as application/octet-stream.
  const detectedType = await detectImageTypeFromBytes(file);
  if (!detectedType || !['image/jpeg', 'image/png'].includes(detectedType)) {
    return `${label} must be a valid JPG, JPEG, or PNG image.`;
  }

  return null;
}

function validateProfile(profile) {
  const errors = [];

  if (profile.name !== undefined) {
    if (!profile.name || profile.name.length < 2 || profile.name.length > 100) {
      errors.push('Name must be between 2 and 100 characters.');
    }
  }

  if (profile.email !== undefined && profile.email) {
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (profile.email.length > 150 || !emailPattern.test(profile.email)) {
      errors.push('Please enter a valid email address.');
    }
  }

  if (profile.phoneNo !== undefined) {
    if (!/^\d{10,15}$/.test(profile.phoneNo || '')) {
      errors.push('Phone number must contain 10 to 15 digits.');
    }
  }

  if (profile.company !== undefined) {
    if (!profile.company || profile.company.length > 200) {
      errors.push('Company name is required and must be 200 characters or fewer.');
    }
  }

  if (profile.gst !== undefined && profile.gst) {
    const gstPattern = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
    if (!gstPattern.test(profile.gst)) {
      errors.push('Please enter a valid 15-character GST number.');
    }
  }

  if (profile.officeAddress !== undefined) {
    if (!profile.officeAddress || profile.officeAddress.length > 500) {
      errors.push('Office address is required and must be 500 characters or fewer.');
    }
  }

  if (profile.product !== undefined && profile.product.length > 150) {
    errors.push('Product / category must be 150 characters or fewer.');
  }

  if (profile.websiteLink !== undefined && profile.websiteLink) {
    if (profile.websiteLink.length > 500 || !isValidHttpUrl(profile.websiteLink)) {
      errors.push('Please enter a valid website URL.');
    }
  }

  if (profile.fbLink !== undefined && profile.fbLink.length > 500) {
    errors.push('Facebook link must be 500 characters or fewer.');
  }

  if (profile.instaLink !== undefined && profile.instaLink.length > 500) {
    errors.push('Instagram link must be 500 characters or fewer.');
  }

  if (profile.businessGoal !== undefined && profile.businessGoal.length > 1000) {
    errors.push('Business goal must be 1000 characters or fewer.');
  }

  if (profile.birthDate !== undefined && profile.birthDate) {
    if (!isValidDateOnly(profile.birthDate)) {
      errors.push('Birth date must be in YYYY-MM-DD format.');
    } else if (isFutureDate(profile.birthDate)) {
      errors.push('Birth date cannot be in the future.');
    }
  }

  if (profile.anniversaryDate !== undefined && profile.anniversaryDate) {
    if (!isValidDateOnly(profile.anniversaryDate)) {
      errors.push('Anniversary date must be in YYYY-MM-DD format.');
    } else if (isFutureDate(profile.anniversaryDate)) {
      errors.push('Anniversary date cannot be in the future.');
    }
  }

  return errors;
}

function normalizeStoredMediaPath(value) {
  if (!value) return '';

  // Legacy C#/Windows rows may contain paths such as:
  // Uploads/Business/name\@mail.com-\_photo.jpg
  // Remove legacy escape slashes before filename characters, then convert
  // genuine Windows directory separators to URL separators.
  return String(value)
    .trim()
    .replace(/\\([@_])/g, '$1')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
}

function normalizePhoneForCompare(value) {
  return String(value ?? '').trim();
}

function normalizeEmailForCompare(value) {
  return String(value ?? '').trim().toLowerCase();
}

async function fetchProfile(pool, memberId) {
  const result = await pool
    .request()
    .input('memberId', sql.Int, memberId)
    .query(PROFILE_SELECT);

  const profile = result.recordset?.[0] || null;
  if (!profile) return null;

  profile.professionalPhotoFileName = normalizeStoredMediaPath(
    profile.professionalPhotoFileName,
  );
  profile.companyLogoFileName = normalizeStoredMediaPath(
    profile.companyLogoFileName,
  );

  return profile;
}

// GET /profile - Always returns the latest profile directly from SQL Server.
exports.getMyProfile = async (req, res) => {
  try {
    const memberId = Number(getMemberId(req));

    if (!Number.isInteger(memberId) || memberId <= 0) {
      return res.status(401).json({
        success: false,
        isSuccess: false,
        message: 'Invalid authenticated member.',
      });
    }

    const pool = await poolPromise;
    const profile = await fetchProfile(pool, memberId);

    if (!profile) {
      return res.status(404).json({
        success: false,
        isSuccess: false,
        message: 'Profile not found.',
      });
    }

    return res.status(200).json({
      success: true,
      isSuccess: true,
      message: 'Profile fetched successfully.',
      data: profile,
    });
  } catch (err) {
    console.error('🚨 Get Profile Error:', err);
    return res.status(500).json({
      success: false,
      isSuccess: false,
      message: 'Unable to fetch profile.',
      error: process.env.NODE_ENV === 'development' ? err.message : undefined,
    });
  }
};

// POST /profile/update - Partial profile update with validation.
exports.updateMyProfile = async (req, res) => {
  const files = req.files || {};

  try {
    const memberId = Number(getMemberId(req));

    if (!Number.isInteger(memberId) || memberId <= 0) {
      await deleteUploadedFiles(files);
      return res.status(401).json({
        success: false,
        isSuccess: false,
        message: 'Invalid authenticated member.',
      });
    }

    const profile = {
      name: trimValue(getBodyValue(req.body, 'Name', 'name')),
      email: trimValue(getBodyValue(req.body, 'Email', 'email')),
      phoneNo: trimValue(getBodyValue(req.body, 'PhoneNo', 'phoneNo')),
      company: trimValue(getBodyValue(req.body, 'Company', 'company')),
      gst: trimValue(getBodyValue(req.body, 'GST', 'gst'))?.toUpperCase(),
      officeAddress: trimValue(getBodyValue(req.body, 'OfficeAddress', 'officeAddress')),
      product: trimValue(getBodyValue(req.body, 'Product', 'product')),
      birthDate: trimValue(getBodyValue(req.body, 'BirthDate', 'birthDate')),
      anniversaryDate: trimValue(getBodyValue(req.body, 'AnniversaryDate', 'anniversaryDate')),
      websiteLink: normalizeWebsite(getBodyValue(req.body, 'WebsiteLink', 'websiteLink')),
      fbLink: trimValue(getBodyValue(req.body, 'FBLink', 'fbLink')),
      instaLink: trimValue(getBodyValue(req.body, 'InstaLink', 'instaLink')),
      businessGoal: trimValue(getBodyValue(req.body, 'BusinessGoal', 'businessGoal')),
    };

    const professionalPhoto = firstUploadedFile(files, 'ProfessionalPhoto');
    const companyLogo = firstUploadedFile(files, 'CompanyLogo');

    const validationErrors = validateProfile(profile);
    const profileImageError = await validateImage(professionalPhoto, 'Profile photo');
    const companyImageError = await validateImage(companyLogo, 'Company logo');

    if (profileImageError) validationErrors.push(profileImageError);
    if (companyImageError) validationErrors.push(companyImageError);

    if (validationErrors.length > 0) {
      await deleteUploadedFiles(files);
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: validationErrors[0],
        errors: validationErrors,
      });
    }

    const hasTextUpdate = Object.values(profile).some((value) => value !== undefined);
    const hasFileUpdate = Boolean(professionalPhoto || companyLogo);

    if (!hasTextUpdate && !hasFileUpdate) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: 'No profile data provided to update.',
      });
    }

    const pool = await poolPromise;

    // Read the authenticated member first. Flutter submits the complete form on
    // every save, including an unchanged phone/email. Duplicate checks must only
    // run when the identifier was actually changed.
    const currentProfile = await fetchProfile(pool, memberId);

    if (!currentProfile) {
      await deleteUploadedFiles(files);
      return res.status(404).json({
        success: false,
        isSuccess: false,
        message: 'Profile not found.',
      });
    }

    const phoneChanged =
      profile.phoneNo !== undefined &&
      normalizePhoneForCompare(profile.phoneNo) !==
        normalizePhoneForCompare(currentProfile.phoneNo);

    const emailChanged =
      profile.email !== undefined &&
      normalizeEmailForCompare(profile.email) !==
        normalizeEmailForCompare(currentProfile.email);

    // Only a genuinely NEW phone number is checked against other members.
    if (phoneChanged && profile.phoneNo) {
      const duplicatePhone = await pool
        .request()
        .input('memberId', sql.Int, memberId)
        .input('phoneNo', sql.VarChar(20), profile.phoneNo)
        .query(`
          SELECT TOP 1 MemberID
          FROM tbl_MemberMaster
          WHERE MemberID <> @memberId
            AND LTRIM(RTRIM(ISNULL(PhoneNo, ''))) = @phoneNo
        `);

      if (duplicatePhone.recordset.length > 0) {
        await deleteUploadedFiles(files);
        return res.status(409).json({
          success: false,
          isSuccess: false,
          message: 'This phone number is already used by another member.',
        });
      }
    }

    // Email comparison is case-insensitive and is also checked only if changed.
    if (emailChanged && profile.email) {
      const duplicateEmail = await pool
        .request()
        .input('memberId', sql.Int, memberId)
        .input('email', sql.NVarChar(150), profile.email)
        .query(`
          SELECT TOP 1 MemberID
          FROM tbl_MemberMaster
          WHERE MemberID <> @memberId
            AND LOWER(LTRIM(RTRIM(ISNULL(Email, '')))) = LOWER(@email)
        `);

      if (duplicateEmail.recordset.length > 0) {
        await deleteUploadedFiles(files);
        return res.status(409).json({
          success: false,
          isSuccess: false,
          message: 'This email address is already used by another member.',
        });
      }
    }

    const request = pool.request().input('memberId', sql.Int, memberId);
    const updates = [];

    const addStringUpdate = (param, column, value, type) => {
      if (value === undefined) return;
      updates.push(`${column} = @${param}`);
      request.input(param, type, value);
    };

    addStringUpdate('Name', 'MemberName', profile.name, sql.NVarChar(100));
    addStringUpdate('Email', 'Email', profile.email, sql.NVarChar(150));
    addStringUpdate('PhoneNo', 'PhoneNo', profile.phoneNo, sql.VarChar(20));
    addStringUpdate('Company', 'BusinessName', profile.company, sql.NVarChar(200));
    addStringUpdate('GST', 'GST', profile.gst, sql.VarChar(20));
    addStringUpdate('OfficeAddress', 'Address', profile.officeAddress, sql.NVarChar(500));
    addStringUpdate('Product', 'Category', profile.product, sql.NVarChar(150));
    addStringUpdate('WebsiteLink', 'Website', profile.websiteLink, sql.NVarChar(500));
    addStringUpdate('FBLink', 'FBLink', profile.fbLink, sql.NVarChar(500));
    addStringUpdate('InstaLink', 'InstaLink', profile.instaLink, sql.NVarChar(500));
    addStringUpdate('BusinessGoal', 'Goal', profile.businessGoal, sql.NVarChar(1000));

    if (profile.birthDate !== undefined) {
      updates.push('DOB = @BirthDate');
      request.input(
        'BirthDate',
        sql.Date,
        profile.birthDate ? new Date(`${profile.birthDate}T00:00:00`) : null,
      );
    }

    if (profile.anniversaryDate !== undefined) {
      updates.push('AnniversaryDate = @AnniversaryDate');
      request.input(
        'AnniversaryDate',
        sql.Date,
        profile.anniversaryDate ? new Date(`${profile.anniversaryDate}T00:00:00`) : null,
      );
    }

    if (professionalPhoto) {
      const filename = professionalPhoto.filename || path.basename(professionalPhoto.path || '');
      const photoPath = `Uploads/Business/${filename}`.replace(/\\/g, '/');
      updates.push('UploadPath = @ProfessionalPhoto');
      updates.push('UploadPathUpdated = GETDATE()');
      request.input('ProfessionalPhoto', sql.NVarChar(500), photoPath);
    }

    if (companyLogo) {
      const filename = companyLogo.filename || path.basename(companyLogo.path || '');
      const logoPath = `Uploads/Business/${filename}`.replace(/\\/g, '/');
      updates.push('CompanyLogo = @CompanyLogo');
      updates.push('CompanyLogoUpdated = GETDATE()');
      request.input('CompanyLogo', sql.NVarChar(500), logoPath);
    }

    if (updates.length === 0) {
      await deleteUploadedFiles(files);
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: 'No supported profile fields were provided.',
      });
    }

    const updateResult = await request.query(`
      UPDATE tbl_MemberMaster
      SET ${updates.join(', ')}
      WHERE MemberID = @memberId
    `);

    if (!updateResult.rowsAffected?.[0]) {
      await deleteUploadedFiles(files);
      return res.status(404).json({
        success: false,
        isSuccess: false,
        message: 'Profile not found.',
      });
    }

    // Return the authoritative row after saving so Flutter can update immediately.
    const updatedProfile = await fetchProfile(pool, memberId);

    return res.status(200).json({
      success: true,
      isSuccess: true,
      message: 'Profile updated successfully.',
      data: updatedProfile,
    });
  } catch (err) {
    await deleteUploadedFiles(files);
    console.error('🚨 Update Profile Error:', err);
    return res.status(500).json({
      success: false,
      isSuccess: false,
      message: 'Unable to update profile.',
      error: process.env.NODE_ENV === 'development' ? err.message : undefined,
    });
  }
};

exports.getMyTraining = async (req, res) => {
  try {
    return res.status(200).json({ success: true, data: [] });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};
