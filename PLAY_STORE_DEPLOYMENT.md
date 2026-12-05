# StudyHack — Google Play Store Deployment Guide

## 1. App Configuration
- **App Name:** StudyHack
- **Android Package:** `com.chandu.kcetapp`
- **Expo SDK:** 54
- **EAS Project ID:** `d28b77ba-ba20-41b4-af4f-2d2798807fe6`
- **Production Build Profile:** `production` in `StudyHack-student/eas.json` (`autoIncrement: true`, generates `.aab` for Google Play Console)

## 2. Privacy Policy URLs
- **Backend Public URL:** `https://<your-backend-domain>/privacy-policy`
- **Student Web URL:** `https://<your-student-web-domain>/privacy-policy`
- **In-App Route:** `/privacy-policy` (linked from Student Profile)

## 3. Permissions & Play Console Declarations
- **`CAMERA`**: Used exclusively during **Live Proctored Tests** with student consent. Live camera frames are streamed only during active test sessions and are not permanently stored.
- **`POST_NOTIFICATIONS` / `NOTIFICATIONS`**: Used for exam schedules, announcements, and test updates.
- **Data Safety**:
  - Account info (Name, Email) collected for authentication and personalization.
  - Payments processed via Razorpay (no card/UPI credentials stored by StudyHack).
  - Users can request data/account deletion via the in-app Feedback / Doubts section.

## 4. Build & Submit Commands
```powershell
cd StudyHack-student
npm install -g eas-cli
eas login
eas build --platform android --profile production
eas submit --platform android --profile production
```
