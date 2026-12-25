<div dir="rtl" align="right">

# 🎬 AtlasSub — סטודיו כתוביות עברי חכם

![גרסה](https://img.shields.io/badge/גרסה-1.9.10-6366f1?style=for-the-badge)
![מצב](https://img.shields.io/badge/מצב-פעיל-22c55e?style=for-the-badge)

## ✨ מה חדש בגרסה 1.9.10

- **אבחון אמיתי ומדויק בסריקת כל מפתחות ה-API (`classifyKeyAuditError`):**
  - מציג את **הקוד הטכני המדויק** (`[HTTP 403]`, `[ovh_long_quota]`, `[bad_response]`, `[HTTP 401 · auth]`, `[server]`, `[network]`) ליד כל שגיאה.
  - **לא מסווג יותר מכסה אנונימית (`OVHcloud` / `"מכסת המודל מלאה"`) או שגיאת פורמט (`bad_response` ב־`Pollinations Quest`) כ"מפתח שגוי"!**
  - מספק הסבר ופתרון ספציפיים לכל סוג תקלה: מכסה אנונימית מלאה, `bad_response` (מפתח תקין אבל המודל לא החזיר תרגום תקין), `ModelScope` (`Alibaba Cloud`), `401`, `403`, `404`, `billing`, `5xx`, ובעיית רשת/VPN.
  - לא מציג קישור "פתח דף מפתחות" על מסלול אנונימי ללא מפתח.
- כולל את כל התיקונים הקודמים (סריקת כל הספקים עם `listAiCredentials(provider, settings)`, מסך מלא נקי, קישור Gemini, הסרת LLM7.io, ניקוי גרשיים אוטומטי ושקט מוחלט בזמן עבודה).

</div>
