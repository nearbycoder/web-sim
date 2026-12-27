#import <UIKit/UIKit.h>
#import <QuartzCore/QuartzCore.h>

// Change the heading or rename a habit and run again.
static NSString *const Headline = @"Daymark";
static NSString *const Habits[] = {@"Drink water", @"Take a walk", @"Read a book", @"Wind down"};
static NSString *const Goals[] = {@"8 glasses", @"20 minutes", @"10 pages", @"5 minutes"};

static NSString *const Week[] = {@"Sunday", @"Monday", @"Tuesday", @"Wednesday",
                                  @"Thursday", @"Friday", @"Saturday"};
static NSString *const Initials[] = {@"S", @"M", @"T", @"W", @"T", @"F", @"S"};
static NSString *const Months[] = {@"Jan", @"Feb", @"Mar", @"Apr", @"May", @"Jun",
                                    @"Jul", @"Aug", @"Sep", @"Oct", @"Nov", @"Dec"};

static UIColor *rgb(unsigned int color) {
    return [UIColor colorWithRed:((color >> 16) & 255) / 255.0
                           green:((color >> 8) & 255) / 255.0
                            blue:(color & 255) / 255.0 alpha:1];
}

static UILabel *label(UIView *parent, NSString *text, CGFloat size, UIColor *color, BOOL bold) {
    UILabel *view = [[UILabel alloc] init];
    view.text = text;
    view.textColor = color;
    view.font = bold ? [UIFont boldSystemFontOfSize:size] : [UIFont systemFontOfSize:size];
    [parent addSubview:view];
    return view;
}

@interface DaymarkController : UIViewController {
    NSString *dates[7], *keys[7];
    NSInteger weekday[7], marks[7], selected, undo;
    UIColor *ink, *green, *mint, *muted, *white;
    UILabel *heading, *date, *summary, *total, *percent, *section;
    UILabel *initials[7], *numbers[7], *habits[4], *goals[4], *checks[4];
    UIButton *tiles[7], *rows[4], *reset;
    UIView *panel, *segments[4];
}
- (BOOL)refreshDate;
@end

@implementation DaymarkController

- (UIButton *)button:(NSString *)identifier radius:(CGFloat)radius {
    UIButton *button = [UIButton buttonWithType:UIButtonTypeCustom];
    button.accessibilityIdentifier = identifier;
    button.layer.cornerRadius = radius;
    [button addTarget:self action:@selector(tapped:) forControlEvents:UIControlEventTouchUpInside];
    [self.view addSubview:button];
    return button;
}

- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = rgb(0xF7F6F0);
    ink = rgb(0x182B26);
    green = rgb(0x135D4D);
    mint = rgb(0xBDEFCB);
    muted = rgb(0x546963);
    white = [UIColor whiteColor];

    heading = label(self.view, Headline, 32, ink, YES);
    date = label(self.view, @"", 14, muted, NO);
    date.textAlignment = NSTextAlignmentRight;
    for (int i = 0; i < 7; i++) {
        tiles[i] = [self button:[NSString stringWithFormat:@"day.%d", i] radius:15];
        initials[i] = label(tiles[i], @"", 12, muted, YES);
        initials[i].textAlignment = NSTextAlignmentCenter;
        numbers[i] = label(tiles[i], @"", 16, ink, YES);
        numbers[i].textAlignment = NSTextAlignmentCenter;
    }

    panel = [[UIView alloc] init];
    panel.layer.cornerRadius = 22;
    panel.backgroundColor = green;
    [self.view addSubview:panel];
    summary = label(panel, @"", 24, white, YES);
    total = label(panel, @"", 15, mint, NO);
    percent = label(panel, @"", 36, mint, YES);
    percent.textAlignment = NSTextAlignmentRight;
    for (int i = 0; i < 4; i++) {
        segments[i] = [[UIView alloc] init];
        segments[i].layer.cornerRadius = 3.5;
        [panel addSubview:segments[i]];
    }

    section = label(self.view, @"Habits", 20, ink, YES);
    reset = [self button:@"reset" radius:0];
    [reset setTitleColor:green forState:UIControlStateNormal];
    reset.titleLabel.font = [UIFont boldSystemFontOfSize:15];
    for (int i = 0; i < 4; i++) {
        rows[i] = [self button:[NSString stringWithFormat:@"habit.%d", i] radius:18];
        habits[i] = label(rows[i], Habits[i], 17, ink, YES);
        goals[i] = label(rows[i], Goals[i], 14, muted, NO);
        checks[i] = label(rows[i], @"", 17, white, YES);
        checks[i].textAlignment = NSTextAlignmentCenter;
        checks[i].layer.cornerRadius = 15;
        checks[i].clipsToBounds = YES;
    }
    [self refreshDate];
}

- (void)render {
    date.text = dates[selected];
    for (int i = 0; i < 7; i++) {
        BOOL active = i == selected;
        tiles[i].backgroundColor = active ? green : marks[i] == 15 ? mint : white;
        initials[i].textColor = active ? mint : muted;
        numbers[i].textColor = active ? white : ink;
        tiles[i].accessibilityLabel = [NSString stringWithFormat:@"%@, %@%@",
            i == 6 ? @"Today" : Week[weekday[i]], dates[i], active ? @", selected" : @""];
    }

    int count = 0;
    for (int i = 0; i < 4; i++) {
        BOOL done = (marks[selected] & (1 << i)) != 0;
        if (done) count++;
        checks[i].text = done ? @"✓" : @"";
        checks[i].backgroundColor = done ? green : rgb(0xE5EDE7);
        rows[i].backgroundColor = done ? rgb(0xDEF4E6) : white;
        rows[i].accessibilityLabel = [NSString stringWithFormat:@"%@, %@, %@",
            Habits[i], Goals[i], done ? @"complete" : @"incomplete"];
    }
    for (int i = 0; i < 4; i++) segments[i].backgroundColor = i < count ? mint : rgb(0x477F71);
    summary.text = selected == 6 ? @"Today" : Week[weekday[selected]];
    total.text = [NSString stringWithFormat:@"%d of 4 complete", count];
    percent.text = [NSString stringWithFormat:@"%d%%", count * 25];
    [reset setTitle:undo ? @"Undo reset" : @"Reset day" forState:UIControlStateNormal];
    reset.hidden = !undo && !count;
}

// Compute calendar days rather than subtracting 24 hours across a DST change.
- (BOOL)refreshDate {
    NSDate *now = [NSDate date];
    // Use the same calendar for the month labels and saved dates, in local time.
    NSCalendar *calendar = [NSCalendar calendarWithIdentifier:@"gregorian"];
    NSInteger today = [calendar component:NSCalendarUnitDay fromDate:now];
    NSInteger month = [calendar component:NSCalendarUnitMonth fromDate:now];
    NSInteger year = [calendar component:NSCalendarUnitYear fromDate:now];
    NSString *key = [NSString stringWithFormat:@"day-%ld-%ld-%ld", (long)year, (long)month, (long)today];
    if (keys[6] && [keys[6] isEqualToString:key]) return NO;

    selected = 6;
    undo = 0;
    for (int i = 0; i < 7; i++) {
        NSDate *day = [calendar dateByAddingUnit:NSCalendarUnitDay value:i - 6 toDate:now options:0];
        NSInteger d = [calendar component:NSCalendarUnitDay fromDate:day];
        NSInteger m = [calendar component:NSCalendarUnitMonth fromDate:day];
        NSInteger y = [calendar component:NSCalendarUnitYear fromDate:day];
        weekday[i] = [calendar component:NSCalendarUnitWeekday fromDate:day] - 1;
        initials[i].text = Initials[weekday[i]];
        numbers[i].text = [NSString stringWithFormat:@"%ld", (long)d];
        NSString *name = m > 0 && m <= 12 ? Months[m - 1] : [NSString stringWithFormat:@"%ld", (long)m];
        dates[i] = [NSString stringWithFormat:@"%@ %ld, %ld", name, (long)d, (long)y];
        keys[i] = [NSString stringWithFormat:@"day-%ld-%ld-%ld", (long)y, (long)m, (long)d];
        marks[i] = [[NSUserDefaults standardUserDefaults] integerForKey:keys[i]];
    }
    [self render];
    return YES;
}

- (void)tapped:(UIButton *)sender {
    NSInteger habit = -1;
    for (int i = 0; i < 4; i++) {
        if (sender == rows[i]) habit = i;
    }
    // A tap may beat the midnight notification. Only a habit on Today
    // should carry over, never a stale reset, date tile or historical edit.
    BOOL markingToday = selected == 6 && habit >= 0;
    if ([self refreshDate] && !markingToday) return;
    for (int i = 0; i < 7; i++) {
        if (sender == tiles[i]) {
            if (selected != i) undo = 0;
            selected = i;
            [self render];
            return;
        }
    }

    if (sender == reset) {
        NSInteger mask = marks[selected];
        marks[selected] = undo;
        undo = mask;
    } else if (habit >= 0) {
        marks[selected] ^= 1 << habit;
        undo = 0;
    }
    [[NSUserDefaults standardUserDefaults] setInteger:marks[selected] forKey:keys[selected]];
    [self render];
}

- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    CGRect bounds = self.view.bounds;
    UIEdgeInsets safe = self.view.safeAreaInsets;
    CGFloat width = bounds.size.width - safe.left - safe.right;
    CGFloat height = bounds.size.height - safe.top - safe.bottom;
    BOOL split = width >= 460 && (height < 540 || (width >= 800 && width > height));
    BOOL small = !split && height < 675;
    BOOL tiny = split ? height < 355 : height < 570;
    CGFloat w = split ? (width - 48) / 2 : width - 40;
    if (w > 444) w = 444;
    CGFloat x = safe.left + (width - (split ? 2 * w + 20 : w)) / 2;
    CGFloat listX = split ? x + w + 20 : x;
    CGFloat row = split ? (height - 92) / 4 : tiny ? 48 : small ? 62 : height > 745 ? 80 : 70;
    if (row < 44) row = 44;
    if (row > 80) row = 80;
    CGFloat gap = tiny ? 5 : small ? 8 : 10;
    CGFloat listHeight = 44 + 4 * (row + gap);

    CGFloat header = tiny ? 36 : 46;
    CGFloat topGap = tiny ? 8 : small ? 12 : 20;
    CGFloat week = tiny ? 46 : small ? 54 : 64;
    CGFloat midGap = tiny ? 8 : small ? 14 : 20;
    CGFloat card = tiny ? 88 : small ? 104 : 126;
    CGFloat lowerGap = tiny ? 4 : small ? 8 : 16;
    CGFloat overview = header + topGap + week + midGap + card;
    CGFloat y = safe.top + (height - overview - (split ? 0 : lowerGap + listHeight)) / 2;

    heading.font = [UIFont boldSystemFontOfSize:w < 250 ? 23 : tiny || small ? 27 : 32];
    heading.frame = CGRectMake(x, y, w - 102, header);
    date.frame = CGRectMake(x + w - 102, y, 102, header);
    y += header + topGap;

    CGFloat space = w < 300 ? 3 : 5;
    CGFloat tile = (w - 6 * space) / 7;
    for (int i = 0; i < 7; i++) {
        tiles[i].frame = CGRectMake(x + i * (tile + space), y, tile, week);
        initials[i].frame = CGRectMake(0, week / 2 - 20, tile, 18);
        numbers[i].frame = CGRectMake(0, week / 2 - 2, tile, 22);
    }
    y += week + midGap;

    panel.frame = CGRectMake(x, y, w, card);
    CGFloat pad = tiny ? 14 : 20;
    CGFloat right = w < 250 ? 66 : tiny || w < 310 ? 84 : 104;
    CGFloat content = w - 2 * pad;
    CGFloat meterY = (card + (tiny ? 49 : 63)) / 2;
    CGFloat top = card - meterY - 7;
    summary.font = [UIFont boldSystemFontOfSize:w < 250 ? 18 : tiny ? 21 : 24];
    summary.frame = CGRectMake(pad, top, content - right, tiny ? 26 : 32);
    total.font = [UIFont systemFontOfSize:w < 250 ? 13 : 15];
    total.frame = CGRectMake(pad, top + (tiny ? 26 : 32), content - right, 22);
    percent.font = [UIFont boldSystemFontOfSize:w < 250 ? 25 : right == 84 ? 30 : 36];
    percent.frame = CGRectMake(w - pad - right, top, right, tiny ? 48 : 54);
    CGFloat barWidth = (content - 15) / 4;
    for (int i = 0; i < 4; i++) segments[i].frame = CGRectMake(pad + i * (barWidth + 5), meterY, barWidth, 7);

    y = split ? safe.top + (height - listHeight) / 2 : y + card + lowerGap;
    section.frame = CGRectMake(listX, y, w - 108, 44);
    reset.frame = CGRectMake(listX + w - 90, y, 90, 44);
    y += 44;
    for (int i = 0; i < 4; i++) {
        y += gap;
        rows[i].frame = CGRectMake(listX, y, w, row);
        habits[i].frame = CGRectMake(18, row / 2 - 21, w - 74, 23);
        goals[i].frame = CGRectMake(18, row / 2 + 2, w - 74, 19);
        checks[i].frame = CGRectMake(w - 46, row / 2 - 15, 30, 30);
        y += row;
    }
}
@end

@interface DaymarkDelegate : UIResponder <UIApplicationDelegate>
@property(nonatomic, strong) UIWindow *window;
@property(nonatomic, strong) DaymarkController *controller;
@end

@implementation DaymarkDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)options {
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    self.controller = [[DaymarkController alloc] init];
    self.window.rootViewController = self.controller;
    [self.window makeKeyAndVisible];
    return YES;
}
- (void)applicationDidBecomeActive:(UIApplication *)application {
    [self.controller refreshDate];
}
- (void)applicationSignificantTimeChange:(UIApplication *)application {
    [self.controller refreshDate];
}
@end

int main(int argc, char **argv) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([DaymarkDelegate class]));
    }
}
