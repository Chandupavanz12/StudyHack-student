import mongoose from 'mongoose';

const { Schema } = mongoose;

const CounterSchema = new Schema(
  {
    _id: { type: String, required: true },
    seq: { type: Number, required: true, default: 0 },
  },
  { collection: 'counters' }
);

const Counter = mongoose.models.Counter || mongoose.model('Counter', CounterSchema);

async function getNextId(sequenceName) {
  const doc = await Counter.findByIdAndUpdate(
    sequenceName,
    { $inc: { seq: 1 } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  ).lean();
  return Number(doc.seq);
}

function withNumericId(schema, sequenceName) {
  schema.add({
    id: { type: Number, unique: true, index: true },
  });

  schema.pre('save', async function preSave() {
    if (!this.isNew) return;
    if (Number.isFinite(this.id)) return;
    this.id = await getNextId(sequenceName);
  });

  return schema;
}

const UserSchema = withNumericId(
  new Schema(
    {
      name: { type: String, required: true, trim: true },
      email: { type: String, required: true, trim: true, lowercase: true, unique: true, index: true },
      password_hash: { type: String, required: true },
      role: { type: String, enum: ['student', 'admin'], default: 'student', index: true },
      is_blocked: { type: Boolean, default: false, index: true },
      block_reason: { type: String, default: '' },
      active_session_id: { type: String, default: null },
      last_otp_verified_at: { type: Date, default: null },
      last_active_at: { type: Date, default: null, index: true },
      created_at: { type: Date, default: () => new Date() },
      updated_at: { type: Date, default: () => new Date() },
    },
    { collection: 'users' }
  ),
  'users'
);

UserSchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const User = mongoose.models.User || mongoose.model('User', UserSchema);

const SettingsSchema = new Schema(
  {
    id: { type: Number, required: true, unique: true, index: true },
    videos_enabled: { type: Boolean, default: true },
    tests_enabled: { type: Boolean, default: true },
    pdfs_enabled: { type: Boolean, default: true },
    pyqs_enabled: { type: Boolean, default: true },
    notifications_enabled: { type: Boolean, default: true },
    subscriptions_disabled: { type: [String], default: [] },
    disabled_exams: { type: [String], default: [] },
    social_links: {
      whatsapp: { type: String, default: '' },
      instagram: { type: String, default: '' },
      youtube: { type: String, default: '' },
    },
    created_at: { type: Date, default: () => new Date() },
    updated_at: { type: Date, default: () => new Date() },
  },
  { collection: 'settings' }
);

SettingsSchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const Settings = mongoose.models.Settings || mongoose.model('Settings', SettingsSchema);

const PlanSchema = withNumericId(
  new Schema(
    {
      code: { type: String, required: true, trim: true, lowercase: true },
      name: { type: String, required: true, trim: true },
      price_paise: { type: Number, required: true, default: 0 },
      original_price_paise: { type: Number, default: 0 },
      duration_days: { type: Number, required: true, default: 365 },
      access_modules: { type: Schema.Types.Mixed, default: ['all'] },
      features: { type: [String], default: [] },
      status: { type: String, enum: ['active', 'inactive'], default: 'active', index: true },
      is_free: { type: Boolean, default: false },
      created_at: { type: Date, default: () => new Date() },
      updated_at: { type: Date, default: () => new Date() },
    },
    { collection: 'plans' }
  ),
  'plans'
);

PlanSchema.index({ code: 1 }, { unique: true });
PlanSchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const Plan = mongoose.models.Plan || mongoose.model('Plan', PlanSchema);

const PaymentSchema = withNumericId(
  new Schema(
    {
      user_id: { type: Number, required: true, index: true },
      plan_id: { type: Number, required: true, index: true },
      amount_paise: { type: Number, required: true, default: 0 },
      status: { type: String, default: 'pending', index: true },
      exam: { type: String, default: 'agri', index: true },
      plan_code: { type: String, index: true },
      plan_name: { type: String },
      access_modules: { type: Schema.Types.Mixed, default: ['all'] },
      target_exams: { type: [String], default: [] },
      allowed_items: { type: Schema.Types.Mixed, default: null },
      duration_days: { type: Number, default: 365 },
      razorpay_order_id: { type: String },
      razorpay_payment_id: { type: String },
      razorpay_signature: { type: String },
      coupon_code: { type: String, default: null, index: true },
      original_amount_paise: { type: Number, default: null },
      discount_paise: { type: Number, default: 0 },
      created_at: { type: Date, default: () => new Date(), index: true },
      updated_at: { type: Date, default: () => new Date() },
      paid_at: { type: Date, default: null },
    },
    { collection: 'payments' }
  ),
  'payments'
);

PaymentSchema.index({ razorpay_order_id: 1 }, { unique: true, sparse: true });
PaymentSchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const Payment = mongoose.models.Payment || mongoose.model('Payment', PaymentSchema);

const UserAccessSchema = withNumericId(
  new Schema(
    {
      user_id: { type: Number, required: true, unique: true, index: true },
      combo_access: { type: Boolean, default: false },
      expiry: { type: Date, default: null },
      pyq_access: { type: Boolean, default: false },
      pyq_expiry: { type: Date, default: null },
      material_access: { type: Boolean, default: false },
      material_expiry: { type: Date, default: null },
      // Set by admin when they manually revoke access. Used by the auto-recovery
      // payment check so it does NOT re-grant access after an intentional revocation
      // (unless the student pays again AFTER the revocation timestamp).
      admin_revoked_at: { type: Date, default: null },
      created_at: { type: Date, default: () => new Date() },
      updated_at: { type: Date, default: () => new Date() },
    },
    { collection: 'user_access' }
  ),
  'user_access'
);

UserAccessSchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const UserAccess = mongoose.models.UserAccess || mongoose.model('UserAccess', UserAccessSchema);

const MenuSchema = withNumericId(
  new Schema(
    {
      name: { type: String, required: true, trim: true },
      route: { type: String, default: null },
      icon: { type: String, default: '📄' },
      resource_type: { type: String, default: 'link' },
      type: { type: String, default: 'student' },
      status: { type: String, default: 'active', index: true },
      menu_order: { type: Number, default: 0 },
      parent_id: { type: Number, default: null, index: true },
      created_at: { type: Date, default: () => new Date() },
      updated_at: { type: Date, default: () => new Date() },
    },
    { collection: 'menus' }
  ),
  'menus'
);

MenuSchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const Menu = mongoose.models.Menu || mongoose.model('Menu', MenuSchema);

const VideoSchema = withNumericId(
  new Schema(
    {
      title: { type: String, required: true, trim: true },
      video_url: { type: String, required: true, trim: true },
      thumbnail_url: { type: String, default: null },
      exam: { type: String, default: 'agri', index: true },
      subject: { type: String, required: true, default: 'General' },
      duration: { type: Number, default: null },
      status: { type: String, default: 'active', index: true },
      sort_order: { type: Number, default: 0, index: true },
      created_at: { type: Date, default: () => new Date(), index: true },
      updated_at: { type: Date, default: () => new Date() },
    },
    { collection: 'videos' }
  ),
  'videos'
);

VideoSchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const Video = mongoose.models.Video || mongoose.model('Video', VideoSchema);

const MaterialSchema = withNumericId(
  new Schema(
    {
      title: { type: String, required: true, trim: true },
      description: { type: String, default: null },
      pdf_url: { type: String, required: true, trim: true },
      thumbnail_url: { type: String, default: null },
      subject: { type: String, required: true, default: 'General' },
      type: { type: String, default: 'pdf', index: true },
      access_type: { type: String, enum: ['free', 'paid'], default: 'free', index: true },
      status: { type: String, default: 'active', index: true },
      menu_id: { type: Number, default: null, index: true },
      sort_order: { type: Number, default: 0, index: true },
      created_at: { type: Date, default: () => new Date(), index: true },
      updated_at: { type: Date, default: () => new Date() },
    },
    { collection: 'materials' }
  ),
  'materials'
);

MaterialSchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const Material = mongoose.models.Material || mongoose.model('Material', MaterialSchema);

export async function getMaterialModel() {
  const dbModule = await import('../config/db.js');
  const conn = dbModule.getFilesConnection();
  if (conn && conn !== mongoose.connection) {
    return conn.models.Material || conn.model('Material', MaterialSchema);
  }
  return Material;
}

const ExamCentreSchema = withNumericId(
  new Schema(
    {
      name: { type: String, required: true, trim: true, unique: true, index: true },
      status: { type: String, default: 'active', index: true },
      created_at: { type: Date, default: () => new Date() },
      updated_at: { type: Date, default: () => new Date() },
    },
    { collection: 'exam_centres' }
  ),
  'exam_centres'
);

ExamCentreSchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const ExamCentre = mongoose.models.ExamCentre || mongoose.model('ExamCentre', ExamCentreSchema);

export async function getExamCentreModel() {
  const dbModule = await import('../config/db.js');
  const conn = dbModule.getFilesConnection();
  if (conn && conn !== mongoose.connection) {
    return conn.models.ExamCentre || conn.model('ExamCentre', ExamCentreSchema);
  }
  return ExamCentre;
}

const ExamCentreYearSchema = withNumericId(
  new Schema(
    {
      centre_id: { type: Number, required: true, index: true },
      year: { type: String, required: true, trim: true, index: true },
      status: { type: String, default: 'active', index: true },
      created_at: { type: Date, default: () => new Date() },
      updated_at: { type: Date, default: () => new Date() },
    },
    { collection: 'exam_centre_years' }
  ),
  'exam_centre_years'
);

ExamCentreYearSchema.index({ centre_id: 1, year: 1 }, { unique: true });
ExamCentreYearSchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const ExamCentreYear = mongoose.models.ExamCentreYear || mongoose.model('ExamCentreYear', ExamCentreYearSchema);

export async function getExamCentreYearModel() {
  const dbModule = await import('../config/db.js');
  const conn = dbModule.getFilesConnection();
  if (conn && conn !== mongoose.connection) {
    return conn.models.ExamCentreYear || conn.model('ExamCentreYear', ExamCentreYearSchema);
  }
  return ExamCentreYear;
}

const PyqSchema = withNumericId(
  new Schema(
    {
      title: { type: String, required: true, trim: true },
      pdf_url: { type: String, required: true, trim: true },
      solution_url: { type: String, default: null },
      subject: { type: String, default: 'General' },
      year: { type: String, required: true, trim: true, index: true },
      centre_id: { type: Number, required: true, index: true },
      access_type: { type: String, enum: ['free', 'paid'], default: 'paid', index: true },
      status: { type: String, default: 'active', index: true },
      sort_order: { type: Number, default: 0, index: true },
      created_at: { type: Date, default: () => new Date(), index: true },
      updated_at: { type: Date, default: () => new Date() },
    },
    { collection: 'pyqs' }
  ),
  'pyqs'
);

PyqSchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const Pyq = mongoose.models.Pyq || mongoose.model('Pyq', PyqSchema);

export async function getPyqModel() {
  const dbModule = await import('../config/db.js');
  const conn = dbModule.getFilesConnection();
  if (conn && conn !== mongoose.connection) {
    return conn.models.Pyq || conn.model('Pyq', PyqSchema);
  }
  return Pyq;
}

const NotificationSchema = withNumericId(
  new Schema(
    {
      title: { type: String, required: true, trim: true },
      message: { type: String, required: true },
      image_url: { type: String, default: '' },
      cta_text: { type: String, default: '' },
      action_route: { type: String, default: '' },
      banner_id: { type: Number, default: null },
      status: { type: String, default: 'active', index: true },
      sort_order: { type: Number, default: 0, index: true },
      created_at: { type: Date, default: () => new Date(), index: true },
      updated_at: { type: Date, default: () => new Date() },
    },
    { collection: 'notifications' }
  ),
  'notifications'
);

NotificationSchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const Notification = mongoose.models.Notification || mongoose.model('Notification', NotificationSchema);

const UserNotificationSchema = withNumericId(
  new Schema(
    {
      user_id: { type: Number, required: true, index: true },
      title: { type: String, required: true, trim: true },
      message: { type: String, required: true },
      status: { type: String, default: 'unread', index: true },
      created_at: { type: Date, default: () => new Date(), index: true },
    },
    { collection: 'user_notifications' }
  ),
  'user_notifications'
);

const UserNotification = mongoose.models.UserNotification || mongoose.model('UserNotification', UserNotificationSchema);

const PasswordResetSchema = withNumericId(
  new Schema(
    {
      user_id: { type: Number, required: true, index: true },
      token: { type: String, required: true, index: true },
      expires_at: { type: Date, required: true, index: true },
      used_at: { type: Date, default: null, index: true },
      created_at: { type: Date, default: () => new Date(), index: true },
    },
    { collection: 'password_resets' }
  ),
  'password_resets'
);

PasswordResetSchema.index({ user_id: 1, token: 1 }, { unique: true });
const PasswordReset = mongoose.models.PasswordReset || mongoose.model('PasswordReset', PasswordResetSchema);

const LoginOtpSchema = withNumericId(
  new Schema(
    {
      user_id: { type: Number, required: true, index: true },
      token: { type: String, required: true, index: true },
      expires_at: { type: Date, required: true, index: true },
      used_at: { type: Date, default: null, index: true },
      created_at: { type: Date, default: () => new Date(), index: true },
    },
    { collection: 'login_otps' }
  ),
  'login_otps'
);

LoginOtpSchema.index({ user_id: 1, token: 1 }, { unique: true });
const LoginOtp = mongoose.models.LoginOtp || mongoose.model('LoginOtp', LoginOtpSchema);

const RegisterOtpSchema = withNumericId(
  new Schema(
    {
      email: { type: String, required: true, index: true },
      token: { type: String, required: true, index: true },
      expires_at: { type: Date, required: true, index: true },
      used_at: { type: Date, default: null, index: true },
      created_at: { type: Date, default: () => new Date(), index: true },
    },
    { collection: 'register_otps' }
  ),
  'register_otps'
);

RegisterOtpSchema.index({ email: 1, token: 1 }, { unique: true });
const RegisterOtp = mongoose.models.RegisterOtp || mongoose.model('RegisterOtp', RegisterOtpSchema);

const SpecimenSchema = withNumericId(
  new Schema(
    {
      image_url: { type: String, required: true },
      options_json: { type: String, required: true },
      correct: { type: Number, required: true },
      status: { type: String, default: 'active', index: true },
      question_text: { type: String, default: null },
      created_at: { type: Date, default: () => new Date(), index: true },
      updated_at: { type: Date, default: () => new Date() },
    },
    { collection: 'specimens' }
  ),
  'specimens'
);

SpecimenSchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const Specimen = mongoose.models.Specimen || mongoose.model('Specimen', SpecimenSchema);

const TestSchema = withNumericId(
  new Schema(
    {
      title: { type: String, required: true },
      is_active: { type: Boolean, default: true, index: true },
      test_mode: { type: String, default: 'practice' },
      start_time: { type: Date, default: null },
      end_time: { type: Date, default: null },
      question_count: { type: Number, default: 0 },
      per_question_seconds: { type: Number, default: 30 },
      marks_correct: { type: Number, default: 4 },
      sort_order: { type: Number, default: 0, index: true },
      created_at: { type: Date, default: () => new Date(), index: true },
      updated_at: { type: Date, default: () => new Date() },
    },
    { collection: 'tests' }
  ),
  'tests'
);

TestSchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const Test = mongoose.models.Test || mongoose.model('Test', TestSchema);

const TestQuestionSchema = withNumericId(
  new Schema(
    {
      test_id: { type: Number, required: true, index: true },
      question_text: { type: String, required: true },
      image_url: { type: String, default: '' },
      option_a: { type: String, required: true },
      option_b: { type: String, required: true },
      option_c: { type: String, required: true },
      option_d: { type: String, required: true },
      correct_option: { type: String, required: true },
      question_order: { type: Number, default: 1, index: true },
      created_at: { type: Date, default: () => new Date() },
    },
    { collection: 'test_questions' }
  ),
  'test_questions'
);

TestQuestionSchema.index({ test_id: 1, question_order: 1 });
const TestQuestion = mongoose.models.TestQuestion || mongoose.model('TestQuestion', TestQuestionSchema);

const ResultSchema = withNumericId(
  new Schema(
    {
      user_id: { type: Number, required: true, index: true },
      test_id: { type: Number, required: true, index: true },
      score: { type: Number, required: true },
      correct_count: { type: Number, required: true },
      wrong_count: { type: Number, required: true },
      total_questions: { type: Number, required: true },
      accuracy: { type: Number, required: true },
      time_taken_sec: { type: Number, required: true },
      responses_json: { type: String, required: true },
      date: { type: Date, default: () => new Date(), index: true },
      created_at: { type: Date, default: () => new Date() },
    },
    { collection: 'results' }
  ),
  'results'
);

ResultSchema.index({ test_id: 1, score: -1, time_taken_sec: 1, date: 1 });
const Result = mongoose.models.Result || mongoose.model('Result', ResultSchema);

const MaterialCompletionSchema = withNumericId(
  new Schema(
    {
      user_id: { type: Number, required: true, index: true },
      material_id: { type: Number, required: true, index: true },
      created_at: { type: Date, default: () => new Date(), index: true },
    },
    { collection: 'material_completions' }
  ),
  'material_completions'
);

MaterialCompletionSchema.index({ user_id: 1, material_id: 1 }, { unique: true });
const MaterialCompletion =
  mongoose.models.MaterialCompletion || mongoose.model('MaterialCompletion', MaterialCompletionSchema);

const FeedbackSchema = withNumericId(
  new Schema(
    {
      user_name: { type: String, required: true },
      user_email: { type: String, required: true },
      message: { type: String, required: true },
      created_at: { type: Date, default: () => new Date(), index: true },
    },
    { collection: 'feedbacks' }
  ),
  'feedbacks'
);

const Feedback = mongoose.models.Feedback || mongoose.model('Feedback', FeedbackSchema);

const ActivitySchema = withNumericId(
  new Schema(
    {
      exam: { type: String, required: true, lowercase: true, trim: true, index: true },
      title: { type: String, required: true, trim: true },
      subtitle: { type: String, default: '' },
      benefits: { type: [String], default: [] },
      access_type: { type: String, enum: ['free', 'paid', 'partial'], default: 'paid' },
      price_paise: { type: Number, default: 0 },
      original_price_paise: { type: Number, default: 0 },
      duration_days: { type: Number, default: 365 },
      items: { type: Array, default: [] },
      is_active: { type: Boolean, default: true, index: true },
      created_at: { type: Date, default: () => new Date(), index: true },
      updated_at: { type: Date, default: () => new Date() },
    },
    { collection: 'activities' }
  ),
  'activities'
);

ActivitySchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const Activity = mongoose.models.Activity || mongoose.model('Activity', ActivitySchema);

const PopupBannerSchema = withNumericId(
  new Schema(
    {
      image_url: { type: String, required: true },
      cta_text: { type: String, default: '' },
      action_route: { type: String, default: '' },
      is_active: { type: Boolean, default: true, index: true },
      push_version: { type: Number, default: 1 },
      pushed_at: { type: Date, default: () => new Date(), index: true },
      created_at: { type: Date, default: () => new Date(), index: true },
      updated_at: { type: Date, default: () => new Date() },
    },
    { collection: 'popup_banners' }
  ),
  'popup_banners'
);

PopupBannerSchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const PopupBanner = mongoose.models.PopupBanner || mongoose.model('PopupBanner', PopupBannerSchema);

const CouponSchema = withNumericId(
  new Schema(
    {
      name: { type: String, required: true, trim: true },
      code: { type: String, required: true, trim: true, uppercase: true, unique: true, index: true },
      discount_type: { type: String, enum: ['amount', 'percentage'], required: true, default: 'percentage' },
      discount_value: { type: Number, required: true, min: 0 },
      valid_until: { type: Date, required: true, index: true },
      max_uses: { type: Number, required: true, min: 1, default: 1 },
      used_count: { type: Number, default: 0 },
      used_by_user_ids: { type: [Number], default: [] },
      student_scope: { type: String, enum: ['global', 'specific'], default: 'global', index: true },
      allowed_student_ids: { type: [Number], default: [] },
      plan_scope: { type: String, enum: ['global', 'specific'], default: 'global', index: true },
      allowed_plans: { type: Array, default: [] },
      is_active: { type: Boolean, default: true, index: true },
      created_at: { type: Date, default: () => new Date(), index: true },
      updated_at: { type: Date, default: () => new Date() },
    },
    { collection: 'coupons' }
  ),
  'coupons'
);

CouponSchema.pre('save', function touchUpdatedAt() {
  this.updated_at = new Date();
});

const Coupon = mongoose.models.Coupon || mongoose.model('Coupon', CouponSchema);

const AccountDeletionRequestSchema = withNumericId(
  new mongoose.Schema(
    {
      id: { type: Number, unique: true, index: true },
      user_id: { type: Number, default: null, index: true },
      name: { type: String, default: '', trim: true },
      email: { type: String, required: true, trim: true, lowercase: true, index: true },
      reason: { type: String, default: '', trim: true },
      status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending', index: true },
      requested_at: { type: Date, default: () => new Date(), index: true },
      reviewed_at: { type: Date, default: null },
    },
    { collection: 'account_deletion_requests' }
  ),
  'account_deletion_requests'
);

const AccountDeletionRequest =
  mongoose.models.AccountDeletionRequest ||
  mongoose.model('AccountDeletionRequest', AccountDeletionRequestSchema);

export {
  AccountDeletionRequest, Activity, Counter, Coupon, ExamCentre,
  ExamCentreYear, Feedback, LoginOtp, Material, MaterialCompletion, Menu, Notification, PasswordReset, Payment, Plan, PopupBanner, Pyq, RegisterOtp, Result, Settings, Specimen,
  Test,
  TestQuestion, User, UserAccess, UserNotification, Video
};

