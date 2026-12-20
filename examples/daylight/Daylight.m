#if __has_include(<UIKit/UIKit.h>)
#import <UIKit/UIKit.h>
#import <QuartzCore/QuartzCore.h>
#else
#import "Declarations.h"
typedef struct CGColor *CGColorRef;
@interface UIColor (Outline)
@property(nonatomic, readonly) CGColorRef CGColor;
@end
@interface CALayer (Outline)
@property(nonatomic) CGColorRef borderColor;
@property(nonatomic) CGFloat borderWidth;
@end
@interface UIView (Accessibility)
@property(nonatomic, copy) NSString *accessibilityLabel;
@property(nonatomic, getter=isHidden) BOOL hidden;
@end
@interface UIImage : NSObject
+ (instancetype)imageNamed:(NSString *)name;
@end
@interface UIImageView : UIView
@property(nonatomic, strong) UIImage *image;
@end
#endif

// Three fictional forecasts. The current temperature is also the first hour.
enum { Hours = 6, Places = 3 };
typedef struct {
    __unsafe_unretained NSString *name, *condition, *artwork;
    int lightX, lightY, radius;
    int high, low, firstHour, temperature[Hours];
    __unsafe_unretained NSString *symbol[Hours];
} Forecast;

static const Forecast forecasts[Places] = {
    {@"Alpine Lake", @"Mostly sunny", @"Alpine.png", 277, 371, 31, 74, 53, 17, {68, 66, 64, 61, 59, 57},
        {@"Sun.png", @"Fair.png", @"Fair.png", @"Dusk.png", @"Moon.png", @"Moon.png"}},
    {@"Cedar Bay", @"Clear night", @"Harbor.png", 279, 313, 26, 65, 47, 22, {57, 55, 54, 53, 51, 49},
        {@"Moon.png", @"Moon.png", @"Moon.png", @"Cloud.png", @"Cloud.png", @"Moon.png"}},
    {@"Silver Pass", @"Light snow", @"Summit.png", 307, 338, 22, 33, 21, 8, {29, 30, 30, 31, 32, 33},
        {@"Snow.png", @"Snow.png", @"Snow.png", @"Cloud.png", @"Cloud.png", @"Fair.png"}},
};

static CGFloat smaller(CGFloat a, CGFloat b) { return a < b ? a : b; }

static UIColor *white(CGFloat opacity) {
    return [UIColor colorWithRed:1 green:1 blue:1 alpha:opacity];
}

static void glass(UIView *view, CGFloat opacity) {
    view.backgroundColor = [UIColor colorWithRed:0.14 green:0.15 blue:0.31 alpha:opacity];
    view.layer.borderColor = white(0.22).CGColor;
    view.layer.borderWidth = 0.8;
}

static UILabel *caption(UIView *parent, NSString *identifier, CGFloat opacity) {
    UILabel *label = [[UILabel alloc] init];
    label.accessibilityIdentifier = identifier;
    label.textColor = white(opacity);
    [parent addSubview:label];
    return label;
}

static UIImageView *picture(UIView *parent, NSString *asset) {
    UIImageView *view = [[UIImageView alloc] init];
    if (asset) view.image = [UIImage imageNamed:asset];
    [parent addSubview:view];
    return view;
}

@interface WeatherController : UIViewController {
    NSInteger place;
    BOOL celsius;
    UIImageView *landscape, *shade, *pin, *up, *down, *clock, *symbols[Hours];
    UIButton *location, *units;
    UILabel *temperature, *conditions, *high, *low, *heading, *time[Hours], *degrees[Hours];
    UIView *light, *panel, *rule;
}
@end

@implementation WeatherController

- (NSString *)degrees:(int)fahrenheit {
    int value = fahrenheit;
    if (celsius) {
        int scaled = 5 * (fahrenheit - 32);
        value = (scaled + (scaled < 0 ? -4 : 4)) / 9;
    }
    return [NSString stringWithFormat:@"%d°", value];
}

- (void)updateTemperatures {
    const Forecast *f = &forecasts[place];
    [units setTitle:celsius ? @"°C" : @"°F" forState:UIControlStateNormal];
    units.accessibilityLabel = celsius ? @"Switch to Fahrenheit" : @"Switch to Celsius";
    temperature.text = [self degrees:f->temperature[0]];
    high.text = [self degrees:f->high];
    low.text = [self degrees:f->low];
    for (int i = 0; i < Hours; i++) degrees[i].text = [self degrees:f->temperature[i]];
}

- (void)layoutLight {
    const Forecast *f = &forecasts[place];
    CGRect scene = landscape.frame;
    CGFloat x = scene.size.width / 402;
    CGFloat y = scene.size.height / 874;
    CGFloat r = f->radius * smaller(x, y);
    light.frame = CGRectMake(x * f->lightX - r, scene.origin.y + y * f->lightY - r, 2 * r, 2 * r);
    light.layer.cornerRadius = r;
}

- (void)updateForecast {
    const Forecast *f = &forecasts[place];
    landscape.image = [UIImage imageNamed:f->artwork];
    [self layoutLight];
    [location setTitle:[NSString stringWithFormat:@"%@  ›", f->name] forState:UIControlStateNormal];
    location.accessibilityLabel = [NSString stringWithFormat:@"%@, next location", f->name];
    conditions.text = f->condition;
    for (int i = 0; i < Hours; i++) {
        int hour = (i + f->firstHour) % 24;
        time[i].text = i == 0 ? @"Now" : [NSString stringWithFormat:@"%d%@", hour % 12 ?: 12, hour < 12 ? @"AM" : @"PM"];
        symbols[i].image = [UIImage imageNamed:f->symbol[i]];
    }
    [self updateTemperatures];
}

- (void)change:(UIButton *)sender {
    NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
    if (sender == units) {
        celsius = !celsius;
        [defaults setInteger:celsius forKey:@"celsius"];
        [self updateTemperatures];
    } else {
        place = (place + 1) % Places;
        [defaults setInteger:place forKey:@"place"];
        [self updateForecast];
    }
}

- (UIButton *)button:(NSString *)identifier {
    UIButton *button = [UIButton buttonWithType:UIButtonTypeSystem];
    button.accessibilityIdentifier = identifier;
    [button setTitleColor:white(1) forState:UIControlStateNormal];
    [button addTarget:self action:@selector(change:) forControlEvents:UIControlEventTouchUpInside];
    [self.view addSubview:button];
    return button;
}

- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = [UIColor colorWithRed:0.18 green:0.24 blue:0.51 alpha:1];
    landscape = picture(self.view, nil);
    landscape.accessibilityIdentifier = @"landscape";
    light = [[UIView alloc] init];
    light.accessibilityIdentifier = @"light";
    light.backgroundColor = [UIColor colorWithRed:1 green:0.987 blue:0.952 alpha:1];
    [self.view addSubview:light];
    shade = picture(self.view, @"Shade.png");
    pin = picture(self.view, @"Locate.png");
    location = [self button:@"location"];
    units = [self button:@"units"];
    glass(units, 0.20);
    temperature = caption(self.view, @"temperature", 1);
    conditions = caption(self.view, @"conditions", 1);
    up = picture(self.view, @"High.png");
    down = picture(self.view, @"Low.png");
    high = caption(self.view, @"high", 0.98);
    low = caption(self.view, @"low", 0.98);

    panel = [[UIView alloc] init];
    panel.accessibilityIdentifier = @"hourly";
    glass(panel, 0.72);
    [self.view addSubview:panel];
    clock = picture(panel, @"Clock.png");
    heading = caption(panel, @"heading", 0.92);
    heading.text = @"Hourly forecast";
    rule = [[UIView alloc] init];
    rule.backgroundColor = white(0.15);
    [panel addSubview:rule];
    for (int i = 0; i < Hours; i++) {
        time[i] = caption(panel, [NSString stringWithFormat:@"hour%d", i], i ? 0.79 : 1);
        symbols[i] = picture(panel, nil);
        degrees[i] = caption(panel, [NSString stringWithFormat:@"degrees%d", i], 1);
        time[i].textAlignment = degrees[i].textAlignment = NSTextAlignmentCenter;
    }
    NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
    NSInteger saved = [defaults integerForKey:@"place"];
    place = saved >= 0 && saved < Places ? saved : 0;
    celsius = [defaults integerForKey:@"celsius"] != 0;
    [self updateForecast];
}

- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    CGRect bounds = self.view.bounds;
    UIEdgeInsets safe = self.view.safeAreaInsets;
    CGFloat w = bounds.size.width - safe.left - safe.right;
    CGFloat h = bounds.size.height - safe.top - safe.bottom;
    BOOL wide = w > h;
    // In landscape, frame the pass between the controls and the forecast.
    // Preserve the vertical space for trees and reflections around the lake.
    CGFloat height = wide ? smaller(bounds.size.width * 1.35, bounds.size.height * 2.3) : bounds.size.height;
    landscape.frame = CGRectMake(0, (bounds.size.height - height) * 0.48, bounds.size.width, height);
    [self layoutLight];
    shade.hidden = !wide;
    shade.frame = bounds;
    CGFloat s = smaller(1.26, smaller(w / (wide ? 690 : 402), h / (wide ? 390 : 778)));
    CGFloat x = safe.left + 30 * s;
    CGFloat y = safe.top + 40 * s;
    pin.frame = CGRectMake(x, y - 10 * s, 20 * s, 20 * s);
    location.frame = CGRectMake(x + 21 * s, y - 22, 166 * s, 44);
    location.titleLabel.font = [UIFont boldSystemFontOfSize:23 * s];
    units.frame = CGRectMake(safe.left + w - 25 * s - 48, y - 22, 48, 44);
    units.titleLabel.font = [UIFont systemFontOfSize:19];
    units.layer.cornerRadius = 22;
    temperature.frame = CGRectMake(x - 10 * s, y + 36 * s, 276 * s, 139 * s);
    temperature.font = [UIFont systemFontOfSize:126 * s];
    conditions.frame = CGRectMake(x, y + 171 * s, 246 * s, 34 * s);
    conditions.font = [UIFont systemFontOfSize:25 * s];
    up.frame = CGRectMake(x - 2 * s, y + 213 * s, 17 * s, 17 * s);
    down.frame = CGRectMake(x + 64 * s, y + 213 * s, 17 * s, 17 * s);
    high.frame = CGRectMake(x + 17 * s, y + 208 * s, 44 * s, 27 * s);
    low.frame = CGRectMake(x + 83 * s, y + 208 * s, 44 * s, 27 * s);
    high.font = low.font = [UIFont systemFontOfSize:18 * s];

    CGFloat f = smaller(1.25, wide ? s : w / 402);
    CGFloat width = wide ? 365 * f : smaller(w - 36 * f, 540);
    CGFloat left = wide ? w - 18 * f - width : (w - width) / 2;
    panel.frame = CGRectMake(safe.left + left, safe.top + h - 175 * f, width, 154 * f);
    panel.layer.cornerRadius = 27 * f;
    clock.frame = CGRectMake(19 * f, 16 * f, 16 * f, 16 * f);
    heading.frame = CGRectMake(42 * f, 11 * f, 226 * f, 26 * f);
    heading.font = [UIFont systemFontOfSize:15 * f];
    rule.frame = CGRectMake(18 * f, 44 * f, width - 36 * f, 0.65);
    CGFloat column = (width - 20 * f) / Hours;
    for (int i = 0; i < Hours; i++) {
        CGFloat a = 10 * f + i * column;
        time[i].frame = CGRectMake(a, 53 * f, column, 22 * f);
        time[i].font = [UIFont systemFontOfSize:13 * f];
        symbols[i].frame = CGRectMake(a + column / 2 - 14 * f, 78 * f, 28 * f, 28 * f);
        degrees[i].frame = CGRectMake(a, 111 * f, column, 26 * f);
        degrees[i].font = [UIFont systemFontOfSize:18 * f];
    }
}
@end

@interface DaylightDelegate : UIResponder <UIApplicationDelegate>
@property(nonatomic, strong) UIWindow *window;
@end

@implementation DaylightDelegate
- (BOOL)application:(UIApplication *)app didFinishLaunchingWithOptions:(NSDictionary *)options {
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    self.window.rootViewController = [[WeatherController alloc] init];
    [self.window makeKeyAndVisible];
    return YES;
}
@end

int main(int argc, char **argv) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([DaylightDelegate class]));
    }
}
