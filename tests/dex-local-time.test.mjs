import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

const names = [
  'parts','labels','value','invalid','date','isoDate','atTime','adjusters',
  'utcBoundaries','clockChanges','calendar','localized','early','badClock','week',
  'conventions','numericDate','textDate','invalidDate','years','invalidAdjustments',
]
const checks = `
class Checks {
    static String utcBoundaries() {
        StringBuilder out = new StringBuilder();
        for (long ms : new long[]{-1,0,946684799999L,946684800000L,951782400000L,1735689599999L,1735689600000L}) {
            Instant instant = Instant.ofEpochMilli(ms);
            ZonedDateTime date = instant.atZone(ZoneOffset.UTC);
            OffsetDateTime offset = instant.atOffset(ZoneOffset.UTC);
            LocalDateTime local = date.toLocalDate().atTime(0,0);
            out.append(date.getYear()).append('-').append(date.getMonthValue()).append('-').append(date.getDayOfMonth());
            out.append(':').append(date.getDayOfYear()).append(':').append(date.getDayOfWeek().ordinal());
            out.append(':').append(date.getMonth().ordinal()).append(':').append(local.getYear()).append(':');
            out.append(instant.atZone(ZoneId.of("UTC")).getYear()).append(':').append(offset.getYear()).append('/');
        }
        return out.toString();
    }
    static String years() {
        LocalDate leap = LocalDate.of(2024,2,29);
        LocalDate century = LocalDate.of(2100,1,31);
        return leap.plusYears(5) + "/" + leap.minusYears(4) + "/" + leap.plusYears(-1)
            + "/" + leap.withDayOfYear(leap.lengthOfYear()) + "/" + leap.withDayOfYear(60)
            + "/" + century.withDayOfYear(60) + "/" + century.withDayOfYear(century.lengthOfYear())
            + "/" + leap.withYear(2100) + "/" + century.withMonth(2) + "/" + century.minusMonths(-1)
            + "/" + (leap.plusYears(0) == leap) + "/" + (leap.withDayOfYear(60) == leap);
    }
    static String invalidAdjustments() {
        LocalDate d = LocalDate.of(2023,2,28);
        String out = "";
        try { d.withDayOfYear(366); } catch (DateTimeException expected) { out += "y"; }
        try { d.withDayOfYear(0); } catch (DateTimeException expected) { out += "z"; }
        try { d.withDayOfMonth(29); } catch (DateTimeException expected) { out += "d"; }
        try { d.withMonth(13); } catch (DateTimeException expected) { out += "m"; }
        try { d.plusYears(Long.MAX_VALUE); } catch (DateTimeException expected) { out += "p"; }
        try { d.minusYears(Long.MIN_VALUE); } catch (DateTimeException expected) { out += "n"; }
        return out;
    }
    static String conventions() {
        Chronology iso = Chronology.ofLocale(Locale.US);
        DecimalStyle digits = DecimalStyle.of(Locale.US);
        String out = iso.getId() + "/" + iso.getCalendarType() + "/" + digits.getZeroDigit()
            + digits.getPositiveSign() + digits.getNegativeSign() + digits.getDecimalSeparator()
            + "/" + digits.equals(DecimalStyle.STANDARD);
        for (FormatStyle s : FormatStyle.values()) {
            out += "/" + DateTimeFormatterBuilder.getLocalizedDateTimePattern(s,null,iso,Locale.US);
        }
        out += "/" + DateTimeFormatterBuilder.getLocalizedDateTimePattern(null,FormatStyle.SHORT,iso,Locale.US);
        out += "/" + DateTimeFormatterBuilder.getLocalizedDateTimePattern(FormatStyle.SHORT,FormatStyle.SHORT,iso,Locale.US);
        try { DateTimeFormatterBuilder.getLocalizedDateTimePattern(null,null,iso,Locale.US); }
        catch (IllegalArgumentException expected) { out += "!"; }
        try { Chronology.ofLocale(null); }
        catch (NullPointerException expected) { out += "!"; }
        return out;
    }
    static String numericDate() {
        DateTimeFormatter raw = DateTimeFormatter.ofPattern("MMddyyyy").withDecimalStyle(DecimalStyle.of(Locale.US));
        LocalDate a = LocalDate.parse("12242026",raw);
        return a + "/" + LocalDate.parse("02292023",raw) + "/" + a.format(raw)
            + "/" + LocalDate.parse("2/9/26",DateTimeFormatter.ofPattern("M/d/yy"))
            + "/" + LocalDate.parse("01/02/2003",DateTimeFormatter.ofPattern("MM/dd/yyyy"))
            + "/" + LocalDate.parse("20200229",DateTimeFormatter.ofPattern("uuuuMMdd"))
            + "/" + LocalDate.parse("2004-04-31",DateTimeFormatter.ofPattern("uuuu-MM-dd"));
    }
    static String textDate() {
        return LocalDate.parse("Jun 7, 2024",DateTimeFormatter.ofPattern("MMM d, yyyy",Locale.US)) + "/"
            + LocalDate.parse("29 February, 2024",DateTimeFormatter.ofPattern("d MMMM, yyyy",Locale.US)) + "/"
            + LocalDate.parse("31 Dec, 1999",DateTimeFormatter.ofPattern("d MMM, yyyy",Locale.US));
    }
    static String invalidDate() {
        String errors = "";
        DateTimeFormatter raw = DateTimeFormatter.ofPattern("MMddyyyy");
        for (String bad : new String[]{"", "1", "1001", "0101", "1231202", "13202020", "00012025", "01002025",
                "01322025", "1225x025", "122520251", "12250000"}) {
            try { LocalDate.parse(bad,raw); }
            catch (DateTimeParseException expected) { errors += "!"; }
        }
        try { LocalDate.parse("Feb 20, 2024",DateTimeFormatter.ofPattern("MMMM d, yyyy",Locale.US)); }
        catch (DateTimeParseException expected) { errors += "!"; }
        return errors;
    }
    static String atTime() {
        LocalDate d = LocalDate.of(2024,2,29);
        LocalDateTime t = d.atTime(23,59,58,765432109);
        return d.atTime(20,0) + "/" + d.atTime(0,4,5) + "/" + t
            + "/" + t.equals(d.atTime(t.toLocalTime())) + "/" + t.getHour()
            + "/" + t.getMinute() + "/" + t.getSecond() + "/" + t.getNano();
    }
    static String clockChanges() {
        LocalDateTime a = LocalDate.of(2023,12,31).atTime(23,50,7,654321);
        return a.plusMinutes(30).withSecond(0).withNano(0) + "/" + a.minusMinutes(90)
            + "/" + a.withNano(10000000).toLocalTime() + "/"
            + a.atZone(ZoneOffset.UTC).toLocalTime() + "/" + (LocalDateTime.now() != null);
    }
    static String adjusters() {
        LocalDate d = LocalDate.of(2024,3,2);
        return d.with(TemporalAdjusters.next(DayOfWeek.SATURDAY)) + "/"
            + (d.with(TemporalAdjusters.nextOrSame(DayOfWeek.SATURDAY)) == d) + "/"
            + d.with(TemporalAdjusters.previous(DayOfWeek.THURSDAY)) + "/"
            + d.with(TemporalAdjusters.previousOrSame(DayOfWeek.TUESDAY)) + "/"
            + TemporalAdjusters.next(DayOfWeek.SUNDAY).adjustInto(d);
    }
    static String calendar() {
        LocalDate d = LocalDate.of(2024,2,29);
        LocalDateTime t = d.atTime(20,3,4,294967295);
        return d.format(DateTimeFormatter.ofPattern("EEE",Locale.US)) + "/"
            + d.format(DateTimeFormatter.ofPattern("EEEE, MMM d",Locale.US)) + "/"
            + d.format(DateTimeFormatter.ofPattern("MMMM yyyy",Locale.US)) + "/"
            + t.format(DateTimeFormatter.ofPattern("M/d/yyyy, h:mm:ss a",Locale.US)) + "/"
            + t.format(DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss.SSSSSSSSS'Z'")) + "/"
            + LocalTime.ofNanoOfDay(4294967295L).format(DateTimeFormatter.ofPattern("HH:mm:ss.SSS")) + "/"
            + d.getDayOfWeek().getDisplayName(TextStyle.SHORT,Locale.US) + "/"
            + d.getMonth().getDisplayName(TextStyle.FULL,Locale.US);
    }
    static String localized() {
        LocalDate d = LocalDate.of(2026,12,22);
        DateTimeFormatter shortTime = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(Locale.US);
        return shortTime.format(LocalTime.MIDNIGHT) + "/" + shortTime.format(LocalTime.NOON) + "/"
            + LocalTime.of(20,0).format(shortTime) + "/"
            + d.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(Locale.US)) + "/"
            + d.atTime(23,59).format(DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM,FormatStyle.SHORT).withLocale(Locale.US));
    }
    static String early() {
        LocalDateTime d = LocalDate.of(1969,12,31).atTime(23,59,59,999888777);
        return d + "/" + d.toLocalDate() + "/" + d.toLocalTime() + "/" + d.toEpochSecond(ZoneOffset.UTC)
            + "/" + d.plusMinutes(1) + "/" + DateTimeFormatter.ISO_INSTANT.format(Instant.ofEpochMilli(-1));
    }
    static String badClock() {
        LocalDate d = LocalDate.of(2024,2,29);
        String out = "";
        try { d.atTime(24,0); } catch (DateTimeException expected) { out += "h"; }
        try { d.atTime(1,-1); } catch (DateTimeException expected) { out += "m"; }
        try { d.atTime(1,2,60); } catch (DateTimeException expected) { out += "s"; }
        try { d.atTime(1,2,3,1000000000); } catch (DateTimeException expected) { out += "n"; }
        try { d.atTime(0,0).withSecond(-1); } catch (DateTimeException expected) { out += "S"; }
        try { d.atTime(0,0).withNano(-1); } catch (DateTimeException expected) { out += "N"; }
        try { DateTimeFormatter.ofPattern("HH 'oops"); } catch (IllegalArgumentException expected) { out += "q"; }
        try { DateTimeFormatter.ofPattern("SSSSSSSSSS"); } catch (IllegalArgumentException expected) { out += "f"; }
        return out;
    }
    static String week() {
        WeekFields us = WeekFields.of(Locale.US);
        String out = us.getFirstDayOfWeek() + "/" + us.getMinimalDaysInFirstWeek() + "/"
            + WeekFields.ISO.getFirstDayOfWeek() + "/" + WeekFields.ISO.getMinimalDaysInFirstWeek();
        try { WeekFields.of(DayOfWeek.SUNDAY,0); } catch (IllegalArgumentException expected) { out += "!"; }
        return out;
    }
    static String isoDate() {
        DateTimeFormatter fmt = DateTimeFormatter.ISO_LOCAL_DATE;
        LocalDate leap = LocalDate.parse("2024-02-29", fmt);
        String out = leap.format(fmt) + "/" + fmt.format(LocalDate.parse("1969-12-31"));
        for (String bad : new String[]{"2023-02-29", "2024-13-01", "2024-1-20", "x024-01-02"}) {
            try { LocalDate.parse(bad, fmt); }
            catch (DateTimeParseException expected) { out += "!"; }
        }
        return out + "/" + (fmt == DateTimeFormatter.ISO_LOCAL_DATE);
    }
    static String parts() {
        LocalTime t = LocalTime.of(23, 59, 58, 765432100);
        return t.getHour() + "/" + t.getMinute() + "/" + t.getSecond() + "/" + t.getNano()
            + "/" + t.toSecondOfDay() + "/" + t.toNanoOfDay();
    }
    static String labels() {
        return LocalTime.MIDNIGHT + "/" + LocalTime.NOON + "/" + LocalTime.of(1, 5, 7) + "/"
            + LocalTime.of(9,0,0,123000000) + "/" + LocalTime.of(2, 3, 0, 1000) + "/"
            + LocalTime.ofNanoOfDay(1L) + "/" + LocalTime.MAX;
    }
    static String value() {
        LocalTime a = LocalTime.of(9,0);
        LocalTime b = LocalTime.ofSecondOfDay(32400L);
        LocalTime c = LocalTime.ofNanoOfDay(a.toNanoOfDay() + 1);
        Set<LocalTime> values = new HashSet<>();
        values.add(a); values.add(b); values.add(c);
        return a.equals(b) + "/" + a.compareTo(b) + "/" + a.hashCode() + "/"
            + a.isBefore(c) + "/" + c.isAfter(b) + "/" + values.size();
    }
    static String invalid() {
        String s = "";
        try { LocalTime.of(-1,0); } catch (DateTimeException e) { s += "H"; }
        try { LocalTime.of(0,60); } catch (DateTimeException e) { s += "M"; }
        try { LocalTime.of(12,1,60); } catch (DateTimeException e) { s += "S"; }
        try { LocalTime.of(4,1,2,1000000000); } catch (DateTimeException e) { s += "N"; }
        try { LocalTime.ofNanoOfDay(86400000000000L); } catch (DateTimeException e) { s += "D"; }
        try { LocalTime.ofSecondOfDay(-1); } catch (DateTimeException e) { s += "T"; }
        try { LocalTime.NOON.isBefore(null); } catch (NullPointerException e) { s += "Z"; }
        return s;
    }
    static String date() {
        LocalTime at = LocalTime.of(9,5,3,456789000);
        LocalDate day = LocalDate.of(2024,2,29);
        return at.format(DateTimeFormatter.ofPattern("HH:mm")) + "/"
            + day.atTime(at).atZone(ZoneOffset.UTC).toInstant().toEpochMilli() + "/"
            + Duration.between(LocalTime.MIN,at).toMillis();
    }
}
`

const android = `
class UnsupportedZone extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Instant.ofEpochMilli(0).atZone(ZoneId.of("America/New_York")).getYear();
    }
}
`
let fixture
test.before(() => {
  if (!sdkTest.skip) fixture = javaFixture({
    imports:'import java.time.*; import java.time.chrono.Chronology; import java.time.format.*; import java.time.temporal.*; import java.util.*;',
    checks, names, android, minApi:26,
  })
})
for (const [i, name] of names.entries()) test('LocalTime ' + name + ' agrees with the JDK', sdkTest, t => {
  const {guest, draw} = runtime(fixture.dex, 'Check' + name)
  t.after(() => guest.close())
  assert.deepEqual(draw(), [fixture.expected[i]])
})

test('Zoned date accessors reject zones without guest calendar rules',sdkTest,()=>{
  assert.throws(()=>runtime(fixture.dex,'UnsupportedZone'),/Unsupported Java date zone/)
})
