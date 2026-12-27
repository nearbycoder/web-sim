#import <UIKit/UIKit.h>

@interface Home : UIViewController {
    UILabel *greeting;
}
@end

@implementation Home
- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = [UIColor systemBackgroundColor];
    greeting = [[UILabel alloc] init];
    greeting.text = @"Hello";
    greeting.font = [UIFont boldSystemFontOfSize:32];
    greeting.textColor = [UIColor labelColor];
    greeting.textAlignment = NSTextAlignmentCenter;
    [self.view addSubview:greeting];
}

- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    greeting.frame = self.view.bounds;
}
@end

@interface AppDelegate : UIResponder <UIApplicationDelegate>
@property(nonatomic, strong) UIWindow *window;
@end

@implementation AppDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)options {
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    self.window.rootViewController = [[Home alloc] init];
    [self.window makeKeyAndVisible];
    return YES;
}
@end

int main(int argc, char **argv) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([AppDelegate class]));
    }
}
