// A minimal declaration-only surface for building this example with LLVM
// outside Xcode. All methods are ordinary iOS imports, resolved at runtime.
typedef double CGFloat;
typedef long NSInteger;
typedef unsigned long NSUInteger;
typedef _Bool BOOL;
typedef struct { CGFloat x, y; } CGPoint;
typedef struct { CGFloat width, height; } CGSize;
typedef struct { CGPoint origin; CGSize size; } CGRect;
typedef struct { CGFloat top, left, bottom, right; } UIEdgeInsets;

static inline CGRect CGRectMake(CGFloat x, CGFloat y, CGFloat width, CGFloat height) {
    return (CGRect){{x, y}, {width, height}};
}

#define nil ((id)0)
#define YES ((BOOL)1)
enum {
    NSTextAlignmentCenter = 1,
    UIButtonTypeSystem = 1,
    UIControlStateNormal = 0,
    UIControlEventTouchUpInside = 1 << 6,
};

__attribute__((objc_root_class))
@interface NSObject { Class isa; }
+ (Class)class;
+ (instancetype)alloc;
- (instancetype)init;
@end

@class NSDictionary;
@interface NSString : NSObject
+ (instancetype)stringWithFormat:(NSString *)format, ...;
@end

@interface NSUserDefaults : NSObject
+ (instancetype)standardUserDefaults;
- (NSInteger)integerForKey:(NSString *)key;
- (void)setInteger:(NSInteger)value forKey:(NSString *)key;
@end

@interface UIColor : NSObject
+ (instancetype)colorWithRed:(CGFloat)red green:(CGFloat)green blue:(CGFloat)blue alpha:(CGFloat)alpha;
+ (instancetype)systemBackgroundColor;
+ (instancetype)secondaryLabelColor;
+ (instancetype)labelColor;
+ (instancetype)whiteColor;
@end

@interface UIFont : NSObject
+ (instancetype)systemFontOfSize:(CGFloat)size;
+ (instancetype)boldSystemFontOfSize:(CGFloat)size;
@end

@interface CALayer : NSObject
@property(nonatomic) CGFloat cornerRadius;
@end

@interface UIResponder : NSObject
@end
@interface UIView : UIResponder
- (instancetype)initWithFrame:(CGRect)frame;
- (void)addSubview:(UIView *)view;
- (void)removeFromSuperview;
@property(nonatomic) CGRect frame;
@property(nonatomic, readonly) CGRect bounds;
@property(nonatomic, readonly) UIEdgeInsets safeAreaInsets;
@property(nonatomic, readonly) CALayer *layer;
@property(nonatomic, strong) UIColor *backgroundColor;
@property(nonatomic, copy) NSString *accessibilityIdentifier;
@end

@interface UILabel : UIView
@property(nonatomic, copy) NSString *text;
@property(nonatomic, strong) UIColor *textColor;
@property(nonatomic, strong) UIFont *font;
@property(nonatomic) NSInteger textAlignment;
@end

@interface UIControl : UIView
- (void)addTarget:(id)target action:(SEL)action forControlEvents:(NSUInteger)events;
@end

@interface UIButton : UIControl
+ (instancetype)buttonWithType:(NSInteger)type;
- (void)setTitle:(NSString *)title forState:(NSUInteger)state;
- (void)setTitleColor:(UIColor *)color forState:(NSUInteger)state;
@property(nonatomic, readonly) UILabel *titleLabel;
@end

@interface UIScreen : NSObject
+ (instancetype)mainScreen;
@property(nonatomic, readonly) CGRect bounds;
@end

@interface UIViewController : UIResponder
@property(nonatomic, strong) UIView *view;
- (void)viewDidLoad;
- (void)viewDidLayoutSubviews;
@end

@interface UIWindow : UIView
@property(nonatomic, strong) UIViewController *rootViewController;
- (void)makeKeyAndVisible;
@end

@protocol UIApplicationDelegate
@end
@class UIApplication;
extern NSString *NSStringFromClass(Class cls);
extern int UIApplicationMain(int argc, char **argv, NSString *principal, NSString *delegate);
