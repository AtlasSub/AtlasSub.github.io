// False-positive sweep for the name-fidelity guard over representative dialogue.
// No network: runs sourceNameCandidates + validateNameFidelity directly.
import { sourceNameCandidates, validateNameFidelity } from '../translator-engine.js';

// [en, faithful he, note] — a faithful translation must produce NO problems.
const faithful = [
  ['Takeru-sama, you have to be patient until your Maken is found.', 'טאקרו-סאמה, צריך להתאזר בסבלנות עד שהמאקו שלך יימצא.', 'the reported line'],
  ['Maybe we should head back.', 'אולי כדאי שנחזור.', 'sentence-initial opener'],
  ['Well, I never said that.', 'טוב, אף פעם לא אמרתי את זה.', 'opener'],
  ['Yes? What is it?', 'כן? מה קרה?', 'short opener'],
  ['He left. Maybe he did.', 'הוא הלך. אולי הוא הלך.', 'opener after a period'],
  ['I am the older sister in this family.', 'אני האחות הגדולה במשפחה הזאת.', 'first person'],
  ['You should wait here.', 'כדאי שתחכה פה.', 'plain you'],
  ['Do you have time?', 'יש לך זמן?', 'question'],
  ['A separate ordinary sentence number 0 is ending.', 'משפט רגיל ונפרד מספר 0 מסתיים.', 'ordinary'],
  ['Find the hidden path.', 'מצא את השביל הנסתר.', 'imperative'],
  ['Take me higher.', 'קח אותי גבוה יותר.', 'lyric'],
  ['It is raining again.', 'שוב יורד גשם.', 'weather'],
  ['The RPG party splits up.', 'הקבוצה מתפצלת.', 'acronym stays lowercase topic'],
  ['Watch it on TV tonight.', 'תצפה בזה בטלוויזיה הערב.', 'all-caps acronym'],
  ['Meet me at 5 PM.', 'תפגוש אותי ב-5 אחר הצהריים.', 'time'],
  ['Dr. Stone examined the sample.', 'ד"ר סטון בדק את הדגימה.', 'title + name'],
  ['Mr. Smith is on the phone.', 'מר סמית׳ בטלפון.', 'title + name'],
  ['The queen finished the letter.', 'המלכה סיימה את המכתב.', 'common noun'],
  ['Captain Aster opened the Lantern Gate.', 'קפטן אסטר פתח את שער הפנסים.', 'two names'],
  ['Captain Aster left the Lantern Gate.', 'קפטן אסטר עזב את שער הפנסים.', 'resume line'],
  ['I saw Captain Arlen. He guarded the Dawn Gate.', 'קפטן ארלן שמר על שער עלות השחר.', 'glossary-faithful'],
  ['Aster hugged his aunt yesterday.', 'אסטר חיבק את דודתו אתמול.', 'kinship evidence word'],
  ['Mira, wait for me!', 'מירה, חכי לי!', 'vocative name at start'],
  ['Rin-nee, come here!', 'רין-נא, בואי הנה!', 'name with suffix hyphen'],
  ['He said "Maybe later" and left.', 'הוא אמר "אולי אחר כך" ויצא.', 'quoted opener'],
  ['ON AIR', 'שידור חי', 'all-caps sign'],
  ['Chapter 3: The Return', 'פרק 3: השיבה', 'title case heading'],
  ['No! Not like that!', 'לא! לא ככה!', 'interjection'],
  ['Hmm... let me think.', 'המם... תן לי לחשוב.', 'hesitation'],
  ['Tokyo is far from here.', 'טוקיו רחוקה מפה.', 'place name mid-sentence'],
  ['We leave for Kyoto tomorrow.', 'מחר אנחנו יוצאים לקיוטו.', 'place name'],
  ['Saber, use your Noble Phantasm!', 'סייבר, השתמש בנובל פנטזם שלך!', 'two terms'],
  ['Is that Shirase-san over there?', 'זאת שיראסה-סאן שם?', 'name + honorific mid-sentence'],
  ['Wise said the skill is ready.', 'ווייז אמרה שהיכולת מוכנה.', 'name sentence-initial'],
  ['I told Wise already.', 'כבר אמרתי לווייז.', 'name mid-sentence'],
  ['The Wise choice is yours.', 'הבחירה החכמה היא שלך.', 'capitalized common adjective at start'],
  ['God, not again...', 'אלוהים, לא שוב...', 'exclamation'],
  ['Oh my God!', 'אלוהים אדירים!', 'exclamation 2'],
  ['Monday, at dawn.', 'ביום שני, עם עלות השחר.', 'weekday'],
  ['See you in January.', 'נתראה בינואר.', 'month'],
  ['The Second Empire fell.', 'האימפריה השנייה נפלה.', 'ordinal'],
  ['Volume II, page four.', 'כרך 2, עמוד ארבע.', 'roman numeral'],
  ['DNA results came back.', 'תוצאות ה-DNA חזרו.', 'acronym mid-sentence'],
  ['The USB port is broken.', 'יציאת ה-USB מקולקלת.', 'acronym mid-sentence 2'],
  ['I live on Fifth Avenue.', 'אני גר בשדרה החמישית.', 'street'],
  ['Go! Go now!', 'לך! לך עכשיו!', 'imperative interjection'],
  ['Stay.', 'הישאר.', 'single word'],
  ['What?!', 'מה?!', 'single interjection'],
  ['Huh?', 'אה?', 'single interjection 2'],
  ['The boss, Mr. Kaiba, is furious.', 'הבוס, מר קאיבה, זועם.', 'appositive name'],
  ['Kaiba-sama has arrived.', 'קאיבה-סאמה הגיע.', 'honorific sentence-initial'],
  ['Seto, wait!', 'סטו, חכה!', 'name vocative'],
  ['Anzu and Honda are here.', 'אנזו והונדה פה.', 'two names'],
  ['Jonouchi-kun passed the test.', 'ג׳ונוצ׳י-קון עבר את המבחן.', 'name + kun'],
];

let falsePositives = 0;
for (const [en, he, note] of faithful) {
  const items = [{ i: 0, en }];
  const problems = validateNameFidelity(items, [{ i: 0, he }], {});
  if (problems.length) {
    falsePositives++;
    console.log('FALSE POSITIVE:', note, '|', en, '->', he, '|', JSON.stringify(problems.map((p) => [p.kind, p.source || p.found])));
  }
}
console.log(`faithful lines: ${faithful.length}, false positives: ${falsePositives}`);

// Contaminated variants must all be caught.
const contaminated = [
  ['Takeru-sama, you have to be patient until your Maken is found.', 'מאסאטו-סאמה, צריך להתאזר בסבלנות עד שהמאקו שלך יימצא.', 'the reported replacement'],
  ['I told Wise already.', 'כבר אמרתי למאסאטו.', 'mid-sentence name replaced'],
  ['Mira, wait for me!', 'מאסאטו, חכה לי!', 'vocative replaced'],
  ['We leave for Kyoto tomorrow.', 'מחר אנחנו יוצאים לטוקיו.', 'city replaced'],
  ['Is that Shirase-san over there?', 'זאת שיראסה שם?', 'honorific dropped'],
];
let missed = 0;
for (const [en, he, note] of contaminated) {
  const problems = validateNameFidelity([{ i: 0, en }], [{ i: 0, he }], {});
  if (!problems.length) {
    missed++;
    console.log('MISSED:', note, '|', en, '->', he);
  }
}
console.log(`contaminated lines: ${contaminated.length}, missed: ${missed}`);

// Show which candidates the extractor sees in tricky lines, for review.
for (const en of ['Wise said the skill is ready.', 'The Wise choice is yours.', 'God, not again...', 'Chapter 3: The Return', 'ON AIR', 'Volume II, page four.', 'Mira, wait for me!', 'He said "Maybe later" and left.']) {
  console.log('candidates:', JSON.stringify(en), '=>', JSON.stringify(sourceNameCandidates(en)));
}
if (falsePositives || missed) process.exit(1);
console.log('PASS title-case sweep: no false positives on faithful lines, all contaminated lines caught');
