#if __has_include(<UIKit/UIKit.h>)
#import <UIKit/UIKit.h>
#import <QuartzCore/QuartzCore.h>
#else
#import "Declarations.h"
#endif

@interface TallyController : UIViewController {
    UILabel *heading, *count, *caption;
    UIButton *add, *reset;
    NSInteger total;
}
@end

@implementation TallyController

- (void)updateLabels {
    count.text = [NSString stringWithFormat:@"%ld", (long)total];
    caption.text = total == 1 ? @"Tap recorded" : @"Taps recorded";
}

- (void)record:(UIButton *)sender {
    total = sender == add ? total + 1 : 0;
    [[NSUserDefaults standardUserDefaults] setInteger:total forKey:@"total"];
    [self updateLabels];
}

- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = [UIColor systemBackgroundColor];
    UIColor *jade = [UIColor colorWithRed:0.02 green:0.46 blue:0.35 alpha:1];

    heading = [[UILabel alloc] init];
    heading.text = @"Tally";
    heading.font = [UIFont boldSystemFontOfSize:26];
    heading.textColor = [UIColor labelColor];
    heading.textAlignment = NSTextAlignmentCenter;
    [self.view addSubview:heading];

    count = [[UILabel alloc] init];
    count.font = [UIFont boldSystemFontOfSize:88];
    count.textAlignment = NSTextAlignmentCenter;
    count.textColor = [UIColor labelColor];
    count.accessibilityIdentifier = @"count";
    [self.view addSubview:count];

    caption = [[UILabel alloc] init];
    caption.font = [UIFont systemFontOfSize:16];
    caption.textAlignment = NSTextAlignmentCenter;
    caption.textColor = [UIColor secondaryLabelColor];
    [self.view addSubview:caption];

    add = [UIButton buttonWithType:UIButtonTypeSystem];
    [add setTitle:@"＋ Add one" forState:UIControlStateNormal];
    [add setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    add.titleLabel.font = [UIFont boldSystemFontOfSize:17];
    add.layer.cornerRadius = 16;
    add.backgroundColor = jade;
    add.accessibilityIdentifier = @"increment";
    [add addTarget:self action:@selector(record:) forControlEvents:UIControlEventTouchUpInside];
    [self.view addSubview:add];

    reset = [UIButton buttonWithType:UIButtonTypeSystem];
    [reset setTitle:@"Reset" forState:UIControlStateNormal];
    [reset setTitleColor:[UIColor secondaryLabelColor] forState:UIControlStateNormal];
    reset.accessibilityIdentifier = @"reset";
    [reset addTarget:self action:@selector(record:) forControlEvents:UIControlEventTouchUpInside];
    [self.view addSubview:reset];

    total = [[NSUserDefaults standardUserDefaults] integerForKey:@"total"];
    [self updateLabels];
}

- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    CGRect bounds = self.view.bounds;
    UIEdgeInsets insets = self.view.safeAreaInsets;
    CGFloat width = bounds.size.width - insets.left - insets.right;
    CGFloat height = bounds.size.height - insets.top - insets.bottom;
    CGFloat w = width > 408 ? 360 : width - 48;
    CGFloat x = insets.left + (width - w) / 2;
    // Keep all five views visible even on the smallest landscape display.
    CGFloat gap = (height - 272) / 4;
    if (gap > 80) gap = 80;
    CGFloat y = insets.top + (height - 272 - 3 * gap) / 2;
    heading.frame = CGRectMake(x, y, w, 36);
    y += 36 + gap;
    count.frame = CGRectMake(x, y, w, 104);
    caption.frame = CGRectMake(x, y + 104, w, 24);
    y += 128 + 2 * gap;
    add.frame = CGRectMake(x, y, w, 56);
    reset.frame = CGRectMake(x, y + 56, w, 52);
}

@end

@interface TallyDelegate : UIResponder <UIApplicationDelegate>
@property(nonatomic, strong) UIWindow *window;
@end

@implementation TallyDelegate
- (BOOL)application:(UIApplication *)app didFinishLaunchingWithOptions:(NSDictionary *)options {
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    self.window.rootViewController = [[TallyController alloc] init];
    [self.window makeKeyAndVisible];
    return YES;
}
@end

int main(int argc, char **argv) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([TallyDelegate class]));
    }
}
