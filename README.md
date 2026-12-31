<div dir="rtl" align="right">

# 🎬 AtlasSub — סטודיו כתוביות עברי חכם

![גרסה](https://img.shields.io/badge/גרסה-1.9.15-6366f1?style=for-the-badge)
![מצב](https://img.shields.io/badge/מצב-פעיל-22c55e?style=for-the-badge)

## ✨ מה חדש בגרסה 1.9.15

- **מנגנון Anti-Stall קשיח (`Promise.race` + `bgSetTimeout` + טיימר גיבוי):** בקשת QA לא יכולה יותר להיתקע לנצח גם אם Firefox או חיבור VPN לא מגיבים ל־`AbortController.abort()`. ברגע שעוברים `19–45 שנ׳` הבקשה משוחררת מיד, ואחרי 2 timeouts ברצף המערכת מדלגת מיידית למודל ה־QA הבא.
- **תיקון רצפי גרשיים מיותרים (`fixHebrewTypography`):** מנקה גם מקרים כמו `טאקרו''''''''''''''` בסוף שורה או לפני פיסוק, תוך שמירה על גרש תקין בתוך שמות (`ג'ורג'`, `צ'יפס`).
- **ספק חדש מובנה — `AxForge` (אירופה):** 3M טוקנים חינם כל 30 יום ללא אימון על הטקסטים, כולל CSP, ממשק וגיבוי ענן.
- **חיווט מלא + פריסטים לשרת מותאם (`custom`):** **OmniRoute מקומי** (`http://localhost:20128/v1`), **Ollama + DictaLM 3.0** (`dicta-il/DictaLM-3.0-24B-Thinking:bf16`) ו־**Cloudflare Workers AI** (`10K Neurons/יום` חינם ללא כרטיס).
- **בקרת איכות קפדנית:** איחוד תקציב 42 תווים לשורה, תיקון סיווג `GLM-5.3-Flash` כך שלא יוקפץ ל־Tier 1, פענוח QA עמיד יותר, ותיקון `cloud-backup.js`.

</div>
