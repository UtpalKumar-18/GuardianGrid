const { z } = require('zod');
const mongoose = require('mongoose');
const TrustedContact = require('../models/TrustedContact');
const User = require('../models/User');

const MAX_CONTACTS_CAP = 10;

const contactSchema = z.object({
  name: z.string().min(1, 'Contact name is required'),
  relationship: z.string().min(1, 'Relationship is required'),
  phone: z.string().optional().default(''),
  email: z.string().email('Invalid email format').optional().or(z.literal('')),
  notificationPreference: z.enum(['socket', 'webpush', 'email']).optional().default('socket'),
});

const getContacts = async (req, res, next) => {
  try {
    const contacts = await TrustedContact.find({
      userId: req.user.userId,
      active: true,
    }).sort({ priorityOrder: 1 });

    return res.status(200).json({ contacts });
  } catch (error) {
    next(error);
  }
};

const addContact = async (req, res, next) => {
  try {
    const parseResult = contactSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parseResult.error.errors[0].message,
        },
      });
    }

    const { name, relationship, phone, email, notificationPreference } = parseResult.data;

    if (!phone && !email) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'At least one of phone or email is required for a trusted contact',
        },
      });
    }

    // Check self-addition prevention
    const currentUser = await User.findById(req.user.userId);
    if (email && currentUser && currentUser.email.toLowerCase() === email.toLowerCase()) {
      return res.status(400).json({
        error: {
          code: 'INVALID_CONTACT',
          message: 'You cannot add yourself as a trusted contact',
        },
      });
    }

    // Check contact limit (max 10)
    const activeCount = await TrustedContact.countDocuments({
      userId: req.user.userId,
      active: true,
    });

    if (activeCount >= MAX_CONTACTS_CAP) {
      return res.status(400).json({
        error: {
          code: 'MAX_CONTACTS_REACHED',
          message: `Maximum limit of ${MAX_CONTACTS_CAP} trusted contacts reached`,
        },
      });
    }

    // Determine priority order (next highest number)
    const lastContact = await TrustedContact.findOne({ userId: req.user.userId })
      .sort({ priorityOrder: -1 })
      .select('priorityOrder');

    const nextPriority = lastContact ? lastContact.priorityOrder + 1 : 1;

    const contact = await TrustedContact.create({
      userId: req.user.userId,
      name,
      relationship,
      phone: phone || '',
      email: email ? email.toLowerCase() : '',
      notificationPreference,
      priorityOrder: nextPriority,
    });

    return res.status(201).json({
      message: 'Trusted contact added successfully',
      contact,
    });
  } catch (error) {
    next(error);
  }
};

const updateContact = async (req, res, next) => {
  try {
    const contactId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(contactId)) {
      return res.status(400).json({
        error: { code: 'INVALID_ID', message: 'Invalid contact ID format' },
      });
    }
    const contact = await TrustedContact.findOne({
      _id: contactId,
      userId: req.user.userId,
    });

    if (!contact) {
      return res.status(404).json({
        error: {
          code: 'CONTACT_NOT_FOUND',
          message: 'Trusted contact not found',
        },
      });
    }

    const parseResult = contactSchema.partial().safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parseResult.error.errors[0].message,
        },
      });
    }

    const { name, relationship, phone, email, notificationPreference } = parseResult.data;

    if (email) {
      const currentUser = await User.findById(req.user.userId);
      if (currentUser && currentUser.email.toLowerCase() === email.toLowerCase()) {
        return res.status(400).json({
          error: {
            code: 'INVALID_CONTACT',
            message: 'You cannot add yourself as a trusted contact',
          },
        });
      }
    }

    if (name !== undefined) contact.name = name;
    if (relationship !== undefined) contact.relationship = relationship;
    if (phone !== undefined) contact.phone = phone;
    if (email !== undefined) contact.email = email ? email.toLowerCase() : '';
    if (notificationPreference !== undefined) contact.notificationPreference = notificationPreference;

    if (!contact.phone && !contact.email) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'At least one of phone or email is required for a trusted contact',
        },
      });
    }

    await contact.save();

    return res.status(200).json({
      message: 'Trusted contact updated successfully',
      contact,
    });
  } catch (error) {
    next(error);
  }
};

const deleteContact = async (req, res, next) => {
  try {
    const contactId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(contactId)) {
      return res.status(400).json({
        error: { code: 'INVALID_ID', message: 'Invalid contact ID format' },
      });
    }
    const contact = await TrustedContact.findOneAndDelete({
      _id: contactId,
      userId: req.user.userId,
    });

    if (!contact) {
      return res.status(404).json({
        error: {
          code: 'CONTACT_NOT_FOUND',
          message: 'Trusted contact not found',
        },
      });
    }

    // Re-index remaining contacts priority orders
    const remainingContacts = await TrustedContact.find({
      userId: req.user.userId,
      active: true,
    }).sort({ priorityOrder: 1 });

    for (let i = 0; i < remainingContacts.length; i++) {
      remainingContacts[i].priorityOrder = i + 1;
      await remainingContacts[i].save();
    }

    return res.status(200).json({
      message: 'Trusted contact deleted successfully',
      deletedId: contactId,
    });
  } catch (error) {
    next(error);
  }
};

const reorderContacts = async (req, res, next) => {
  try {
    const { contactIds } = req.body;
    if (!Array.isArray(contactIds) || contactIds.length === 0) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'contactIds must be a non-empty array of contact ObjectIds',
        },
      });
    }

    const uniqueIds = [...new Set(contactIds.map(String))];
    if (uniqueIds.length !== contactIds.length || uniqueIds.some((id) => !mongoose.Types.ObjectId.isValid(id))) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'contactIds must contain unique, valid ObjectIds',
        },
      });
    }

    const ownedContacts = await TrustedContact.find({
      userId: req.user.userId,
      active: true,
    }).select('_id');

    const ownedSet = new Set(ownedContacts.map((c) => c._id.toString()));
    if (uniqueIds.some((id) => !ownedSet.has(id))) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'One or more contactIds do not belong to your active contacts',
        },
      });
    }

    // Update priorityOrder for each provided contact, then append any omitted active contacts cleanly
    const orderedIds = [
      ...uniqueIds,
      ...ownedContacts.map((c) => c._id.toString()).filter((id) => !uniqueIds.includes(id)),
    ];

    await Promise.all(
      orderedIds.map((id, index) =>
        TrustedContact.updateOne(
          { _id: id, userId: req.user.userId },
          { $set: { priorityOrder: index + 1 } }
        )
      )
    );

    const updatedContacts = await TrustedContact.find({
      userId: req.user.userId,
      active: true,
    }).sort({ priorityOrder: 1 });

    return res.status(200).json({
      message: 'Trusted contacts reordered successfully',
      contacts: updatedContacts,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getContacts,
  addContact,
  updateContact,
  deleteContact,
  reorderContacts,
};
