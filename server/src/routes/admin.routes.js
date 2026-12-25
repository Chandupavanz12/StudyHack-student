import { Router } from 'express';

import {
  createCouponAdmin,
  deleteCouponAdmin,
  listAllPlansForCouponAdmin,
  listCouponsAdmin,
  updateCouponAdmin,
} from '../controllers/coupon.controller.js';
import { requireAuth } from '../middleware/auth.js';
import { requireRole } from '../middleware/requireRole.js';
import {
  uploadImage,
  uploadMaterial,
  uploadMaterialPrivate,
  uploadPyqPdf,
  uploadPyqPdfPublic as uploadPyqPdfPublicMulter,
} from '../middleware/upload.js';

import {
  approveDeletionRequest,
  addTestQuestion,
  blockStudent,
  createExamCentre,
  createExamCentreYear,
  createMaterial,
  createMenu,
  createNotification,
  createPlan,
  createPyq,
  createSpecimen,
  createStudent,
  createTest,
  createTestWithQuestions,
  createVideo,
  deleteExamCentre,
  deleteExamCentreYear,
  deleteFeedback,
  deleteMaterial,
  deleteMenu,
  deleteNotification,
  deletePayments,
  deletePlan,
  deletePyq,
  deleteSpecimen,
  deleteStudent,
  deleteTest,
  deleteTestQuestion,
  deleteVideo,
  reorderContent,
  exportResultsCsv,
  getAnalytics,
  getDashboard,
  getFeedbacks,
  getMenus,
  getSettings,
  getSocialLinksAdmin,
  updateSocialLinksAdmin,
  getTestQuestions,
  listDeletionRequests,
  listExamCentres,
  listExamCentreYears,
  listMaterials,
  listNotifications,
  listPayments,
  listPlans,
  listPyqs,
  listResults,
  listSpecimens,
  listStudents,
  listTests,
  listVideos,
  manageStudentSubscription,
  rejectDeletionRequest,
  reorderMenus,
  replyFeedback,
  unblockStudent,
  updateExamCentre,
  updateExamCentreYear,
  updateMaterial,
  updateMenu,
  updateNotification,
  updatePlan,
  updatePyq,
  updateSettings,
  updateSpecimen,
  updateStudent,
  updateTest,
  updateTestQuestion,
  updateVideo,
  uploadMaterialPdf,
  uploadMaterialPdfPrivate,
  uploadPyqPdfPrivate,
  uploadPyqPdfPublic,
  uploadSpecimenImage
} from '../controllers/admin.mysql.controller.js';

import {
  createAdminBanner,
  createAdminExamMaterial,
  createAdminExamPlan,
  createAdminExamPyq,
  createAdminExamModelPaper,
  createAdminExamTest,
  createBulkPlan,
  deleteAdminBanner,
  deleteAdminExamMaterial,
  deleteAdminExamModelPaper,
  deleteAdminExamPlan,
  deleteAdminExamPyq,
  deleteAdminExamTest,
  deleteBulkPlan,
  getAdminBanners,
  getAdminExamMaterials,
  getAdminExamModelPapers,
  getAdminExamPlans,
  getAdminExamPyqs,
  getAdminExamTests,
  getBulkPlanCatalog,
  listBulkPlans,
  updateAdminBanner,
  updateAdminExamMaterial,
  updateAdminExamModelPaper,
  updateAdminExamPlan,
  updateAdminExamPyq,
  updateBulkPlan,
  listAdminActivities,
  createAdminActivity,
  updateAdminActivity,
  deleteAdminActivity,
  getAdminPopupBanners,
  moveAdminPyqToModelPaper,
  createAdminPopupBanner,
  updateAdminPopupBanner,
  pushAdminPopupBanner,
  deleteAdminPopupBanner,
} from '../controllers/exam.controller.js';

import {
  listLiveProctorSessions,
  flagProctorSessionCopied,
} from '../controllers/proctor.controller.js';

export const adminRouter = Router();

adminRouter.use(requireAuth, requireRole('admin'));

adminRouter.get('/dashboard', getDashboard);

adminRouter.get('/banners', getAdminBanners);
adminRouter.post('/banners', createAdminBanner);
adminRouter.put('/banners/:id', updateAdminBanner);
adminRouter.delete('/banners/:id', deleteAdminBanner);

// Exam Content Management (PUC, KCET, NEET)
adminRouter.get('/exam/materials', getAdminExamMaterials);
adminRouter.post('/exam/materials', createAdminExamMaterial);
adminRouter.put('/exam/materials/:id', updateAdminExamMaterial);
adminRouter.delete('/exam/materials/:id', deleteAdminExamMaterial);

adminRouter.get('/exam/pyqs', getAdminExamPyqs);
adminRouter.post('/exam/pyqs', createAdminExamPyq);
adminRouter.put('/exam/pyqs/:id', updateAdminExamPyq);
adminRouter.delete('/exam/pyqs/:id', deleteAdminExamPyq);
adminRouter.post('/exam/pyqs/:id/move-to-model-paper', moveAdminPyqToModelPaper);

adminRouter.get('/exam/model-papers', getAdminExamModelPapers);
adminRouter.post('/exam/model-papers', createAdminExamModelPaper);
adminRouter.put('/exam/model-papers/:id', updateAdminExamModelPaper);
adminRouter.delete('/exam/model-papers/:id', deleteAdminExamModelPaper);

adminRouter.get('/exam/tests', getAdminExamTests);
adminRouter.post('/exam/tests', createAdminExamTest);
adminRouter.delete('/exam/tests/:id', deleteAdminExamTest);

adminRouter.get('/exam/plans', getAdminExamPlans);
adminRouter.post('/exam/plans', createAdminExamPlan);
adminRouter.put('/exam/plans/:id', updateAdminExamPlan);
adminRouter.delete('/exam/plans/:id', deleteAdminExamPlan);

adminRouter.get('/bulk-plans/catalog', getBulkPlanCatalog);
adminRouter.get('/bulk-plans', listBulkPlans);
adminRouter.post('/bulk-plans', createBulkPlan);
adminRouter.put('/bulk-plans/:id', updateBulkPlan);
adminRouter.delete('/bulk-plans/:id', deleteBulkPlan);

adminRouter.get('/activities', listAdminActivities);
adminRouter.post('/activities', createAdminActivity);
adminRouter.put('/activities/:id', updateAdminActivity);
adminRouter.delete('/activities/:id', deleteAdminActivity);

adminRouter.get('/popup-banners', getAdminPopupBanners);
adminRouter.post('/popup-banners', createAdminPopupBanner);
adminRouter.put('/popup-banners/:id', updateAdminPopupBanner);
adminRouter.post('/popup-banners/:id/push', pushAdminPopupBanner);
adminRouter.delete('/popup-banners/:id', deleteAdminPopupBanner);

adminRouter.get('/deletion-requests', listDeletionRequests);
adminRouter.post('/deletion-requests/:id/approve', approveDeletionRequest);
adminRouter.post('/deletion-requests/:id/reject', rejectDeletionRequest);

adminRouter.get('/proctor/live', listLiveProctorSessions);
adminRouter.post('/proctor/flag', flagProctorSessionCopied);

adminRouter.get('/menu', getMenus);
adminRouter.post('/menu', createMenu);
adminRouter.put('/menu/:id', updateMenu);
adminRouter.delete('/menu/:id', deleteMenu);
adminRouter.put('/menu/reorder', reorderMenus);

adminRouter.get('/students', listStudents);
adminRouter.post('/students', createStudent);
adminRouter.put('/students/:id', updateStudent);
adminRouter.post('/students/:id/subscribe', manageStudentSubscription);
adminRouter.post('/students/:id/block', blockStudent);
adminRouter.post('/students/:id/unblock', unblockStudent);
adminRouter.delete('/students/:id', deleteStudent);

adminRouter.post('/upload/specimen-image', uploadImage.any(), uploadSpecimenImage);
adminRouter.post('/upload/material-pdf', uploadMaterial.single('file'), uploadMaterialPdf);
adminRouter.post('/upload/material-private', uploadMaterialPrivate.single('file'), uploadMaterialPdfPrivate);
adminRouter.post('/upload/pyq-pdf', uploadPyqPdf.single('file'), uploadPyqPdfPrivate);
adminRouter.post('/upload/pyq-public', uploadPyqPdfPublicMulter.single('file'), uploadPyqPdfPublic);

adminRouter.get('/exam-centres', listExamCentres);
adminRouter.post('/exam-centres', createExamCentre);
adminRouter.put('/exam-centres/:id', updateExamCentre);
adminRouter.delete('/exam-centres/:id', deleteExamCentre);
adminRouter.post('/exam-centres/:centreId/years', createExamCentreYear);
adminRouter.get('/exam-centres/:centreId/years', listExamCentreYears);
adminRouter.put('/exam-centre-years/:id', updateExamCentreYear);
adminRouter.delete('/exam-centre-years/:id', deleteExamCentreYear);

adminRouter.post('/reorder', reorderContent);
adminRouter.post('/videos', createVideo);
adminRouter.get('/videos', listVideos);
adminRouter.put('/videos/:id', updateVideo);
adminRouter.delete('/videos/:id', deleteVideo);

adminRouter.post('/materials', createMaterial);
adminRouter.get('/materials', listMaterials);
adminRouter.put('/materials/:id', updateMaterial);
adminRouter.delete('/materials/:id', deleteMaterial);

adminRouter.get('/plans', listPlans);
adminRouter.post('/plans', createPlan);
adminRouter.put('/plans/:id', updatePlan);
adminRouter.delete('/plans/:id', deletePlan);

adminRouter.get('/payments', listPayments);
adminRouter.delete('/payments', deletePayments);

adminRouter.post('/notifications', createNotification);
adminRouter.get('/notifications', listNotifications);
adminRouter.put('/notifications/:id', updateNotification);
adminRouter.delete('/notifications/:id', deleteNotification);

adminRouter.post('/specimens', createSpecimen);
adminRouter.get('/specimens', listSpecimens);
adminRouter.put('/specimens/:id', updateSpecimen);
adminRouter.delete('/specimens/:id', deleteSpecimen);

adminRouter.post('/tests', createTest);
adminRouter.post('/tests/builder', createTestWithQuestions);
adminRouter.get('/tests', listTests);
adminRouter.put('/tests/:id', updateTest);
adminRouter.delete('/tests/:id', deleteTest);
adminRouter.get('/tests/:id/questions', getTestQuestions);
adminRouter.post('/tests/:id/questions', addTestQuestion);
adminRouter.put('/tests/:id/questions/:questionId', updateTestQuestion);
adminRouter.delete('/tests/:id/questions/:questionId', deleteTestQuestion);

adminRouter.get('/settings', getSettings);
adminRouter.put('/settings', updateSettings);
adminRouter.get('/social-links', getSocialLinksAdmin);
adminRouter.put('/social-links', updateSocialLinksAdmin);

adminRouter.get('/results', listResults);
adminRouter.get('/results/export.csv', exportResultsCsv);

adminRouter.post('/pyqs', createPyq);
adminRouter.get('/pyqs', listPyqs);
adminRouter.put('/pyqs/:id', updatePyq);
adminRouter.delete('/pyqs/:id', deletePyq);

adminRouter.get('/analytics', getAnalytics);

adminRouter.get('/feedback', getFeedbacks);
adminRouter.post('/feedback/reply/:id', replyFeedback);
adminRouter.delete('/feedback/:id', deleteFeedback);

adminRouter.get('/coupons/plans-catalog', listAllPlansForCouponAdmin);
adminRouter.get('/coupons', listCouponsAdmin);
adminRouter.post('/coupons', createCouponAdmin);
adminRouter.put('/coupons/:id', updateCouponAdmin);
adminRouter.delete('/coupons/:id', deleteCouponAdmin);
