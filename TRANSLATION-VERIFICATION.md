# בדיקות מנועי תרגום, SubStudio 1.8.38 · 17.12.2026

**המלצה מעשית:** אם יש לך פרויקט Google AI Studio בחינם וללא חיוב, התחל בהשוואה עם Gemini 3.5 Flash-Lite. אם אינו זמין או נתקעת במכסה, נסה GPT-OSS 120B ב-GroqCloud Free או Muse Ember 1.1 ב-OpenRouter. זו המלצה על סדר ניסוי, לא דירוג איכות שנמדד. אם אי אפשר לשתף כתוביות, נסה קודם את התרגום המקומי ב-Chrome תומך, עם חבילת עברית מוכנה.

| מסלול | מה אומת בפועל | מה לא אומת |
| --- | --- | --- |
| Gemini ישיר | מסמכי Google מציגים את שלושת המודלים במסלול Free; בקשת OPTIONS ללא מפתח אישרה CORS ל-`x-goog-api-key`; בדיקות מדומות בדקו פורמט ותרגום דרך הממשק | קריאת תרגום עם מפתח תקף, זמינות מכסה לחשבון, איכות בעברית |
| GroqCloud ישיר | שלושת המודלים מופיעים ברשימת Groq Free; OPTIONS ללא מפתח אישרה CORS ל-`Authorization`; הנתיב נבדק עם תגובות מדומות | קריאת תרגום עם מפתח תקף, מכסת החשבון, איכות בעברית |
| OpenRouter / Muse Ember 1.1 | הרשומה `meta/muse-ember-1.1:free` הופיעה עם קלט ופלט טקסט ומחירי קלט ופלט אפס; OPTIONS הסכימה לבקשת דפדפן. בדיקות מדומות של OpenRouter כיסו סינון למחיר אפס, מפתח ומכסה | הפקת כתוביות חיה במודל, זמינות המכסה בחשבון ואיכות בעברית |
| OVHcloud / Mistral Small | בקשת תרגום אנונימית חיה לאותה דוגמת SRT נענתה ב-HTTP 429 | לא הוחזר תרגום להשוואה |
| Pollinations Classic | הקטלוג הציבורי הציג את מודל הטקסט החינמי. בקשה חיה אחת עם אותו SRT והמודל הרשום נענתה ב-HTTP 400 (מזהה מודל נדחה) | לא הוחזר תרגום להשוואה; לא בוצעו עקיפות או ניסיונות חוזרים |
| Chrome Translator | Google מתעדת `he`. Chrome בבדיקה החזיר `downloadable` עבור `en`→`he`; יצירת המתרגם לא הושלמה בחלון הבדיקה | ביצוע על מכשיר המשתמש, איכות ואמינות הורדת החבילה |
| Grok / xAI | API נפרד עם תמחור לפי שימוש, קרדיטים או חשבונית. בדיקת OPTIONS בלבד יצאה ללא מפתח. לא נוסף כספק פעיל | לא בוצעה בקשת תרגום בתשלום |
| DeepL / LibreTranslate | DeepL חוסם API ישיר מהדפדפן לפי תיעוד הספק. LibreTranslate מפרסם מודל אנגלית→עברית להרצה עצמית | לא שונו התשתית או מסלול הפריסה כדי להוסיף שרת |

בדיקות OPTIONS חיות מוכיחות שהנתיב ענה לשאלת CORS עם הכותרות הדרושות, לא שסיום בקשת תרגום עם מפתח יעבוד. לא הופעלה גישה לחשבון ולא בוצעה רכישה. רשימות ומכסות יכולות להשתנות.

## בדיקת איכות זהה לכל ספק פעיל

טען את `tests/fixtures/provider-evaluation.srt`, השאר את מסלול האתר והעותק הראשי שלך ללא שינוי, פתח ״תרגום AI״ ואז ״השוואה ושחזור״. בחר מועמדים להשוואה על אותו קטע. אשר שיתוף רק לספקים שברצונך לבדוק. מודל מקומי אפשר לבדוק על עותק נפרד; הוא לא משתתף בהשוואת הענן מתוך המסך. אפשר להזין במילון `Maya = מאיה`, `Noam = נועם`, `Blue Gate = השער הכחול` ו-`Gate = שער`, כל ערך בשורה משלו.

- שורות 1–2: התנאי וההמשך צריכים להיקרא כמשפט אחד גם כשהכתובית מתחלפת. אין לאחד או להזיז תזמונים.
- שורות 3–4: ״Piece of cake״ צריך להישמע כמו ביטוי בעברית, ו-״Yeah, right״ צריך לשמור על אירוניה. לא לאבד את המידע על החוב ועל 20 דולר.
- שורות 1, 2, 4 ו-5: בדוק עקביות בשמות מאיה, נועם והשער הכחול. אסור להכניס שם שלא נמצא בשורת המקור.
- שורה 5: בדוק RTL וסדר המספרים 7 ו-11 בנגן וב-SRT מיוצא. בדוק את מהירות הקריאה, את חמשת האינדקסים ואת זמני ההתחלה והסיום.

בדיקות אוטומטיות השתמשו בתרגומים שנכתבו מראש כדי לאמת את התוכנה: עצירה אם ספק גיבוי נדחה, התקדמות לאחר אישור, מפתח פעיל יחיד לספק ישיר (החלפה ידנית בלבד), היעדר דליפת מפתח בין הספקים, שמירת תוצאות לאחר רענון, דחיית שם שגוי, ייצוא RTL ושמירת תזמונים. התרגומים האלה הם **לא** מדידת איכות של מודל, וצילומי המסך של בדיקת GroqCloud והרצת התרגום הם מסימולציה.

מגבלת מכסה, קצב או יתרה אינה מחליפה מפתח או חשבון אוטומטית. ב-ModelScope ובמסלול התרגום של Pollinations נשמרה האפשרות הקיימת להשתמש במפתח שמור אחר רק על HTTP 401 שהספק ייחס במפורש למפתח פסול, פג או דלוף, בלי סימן למגבלת קצב, מכסה או חיוב. כשל בבדיקת הזכאות ל-Quest אינו מחליף מפתח.

## מקורות רשמיים

- Google: [תמחור](https://ai.google.dev/gemini-api/docs/pricing?authuser=0), [מודל Gemini 3.5 Flash-Lite](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite?authuser=0), [מודל Gemini 3.8 Flash](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash?hl=en), [מודל Gemini 3.1 Flash-Lite](https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite?hl=en), [מפתחות ואבטחה](https://ai.google.dev/gemini-api/docs/api-key/), [מכסות לפי חשבון](https://ai.google.dev/gemini-api/docs/rate-limits?authuser=1)
- GroqCloud: [מכסות](https://console.groq.com/docs/rate-limits), [תאימות Chat Completions](https://console.groq.com/docs/openai), [חיוב](https://console.groq.com/docs/billing-faqs), [תוכניות API](https://console.groq.com/docs/service-tiers)
- OpenRouter: [מודל Muse Ember 1.1](https://openrouter.ai/meta/muse-ember-1.1:free), [נתיבי המודל ומחיר](https://openrouter.ai/api/v1/models/meta/muse-ember-1.1:free/endpoints), [מגבלות ומכסות](https://openrouter.ai/docs/api_reference/limits), [שאלות נפוצות](https://openrouter.ai/docs/faq)
- אחרות: [Chrome Translator](https://developer.chrome.com/docs/ai/translator-api), [Grok: תמחור](https://docs.grok.com/developers/pricing) ו[חיוב](https://docs.grok.com/console/billing), [DeepL: מגבלת CORS](https://developers.deepl.com/docs/best-practices/cors-requests), [LibreTranslate: שפות](https://docs.libretranslate.com/guides/supported_languages/), [קטלוג Classic](https://text.pollinations.ai/models), [קטלוג OVHcloud](https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/models)
