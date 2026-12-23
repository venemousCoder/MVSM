const mongoose = require('mongoose');

const AppSettingsSchema = new mongoose.Schema({
  key: {
    type: String,
    required: true,
    unique: true,
    default: 'global'
  },
  currency: {
    type: String,
    enum: ['NGN', 'USD', 'GBP', 'EUR', 'GHS'],
    default: 'NGN',
    required: true
  },
  updatedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

const AppSettings = mongoose.model('AppSettings', AppSettingsSchema);

module.exports = AppSettings;
