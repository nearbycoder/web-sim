// Declaration-only subset for Clang's Web Sim preview. Actual Xcode projects
// resolve UIKit from Apple's SDK and never use this directory.
#import <Foundation/Foundation.h>

enum {
    UIButtonTypeCustom = 0,
    NSTextAlignmentLeft = 0,
    NSTextAlignmentRight = 2,
    UIControlEventValueChanged = 1 << 12,
    UIControlEventEditingChanged = 1 << 17
};

@interface UIView (PreviewProperties)
@property(nonatomic, copy) NSString *accessibilityLabel;
@property(nonatomic, getter=isUserInteractionEnabled) BOOL userInteractionEnabled;
@property(nonatomic, getter=isHidden) BOOL hidden;
@property(nonatomic) CGFloat alpha;
@property(nonatomic) BOOL clipsToBounds;
@end

@interface UIControl (PreviewProperties)
@property(nonatomic, getter=isEnabled) BOOL enabled;
@property(nonatomic, getter=isSelected) BOOL selected;
@end

static inline CGSize CGSizeMake(CGFloat w, CGFloat h) { return (CGSize){w, h}; }
static inline CGPoint CGPointMake(CGFloat x, CGFloat y) { return (CGPoint){x, y}; }
static inline CGFloat CGRectGetWidth(CGRect r) { return r.size.width; }
static inline CGFloat CGRectGetHeight(CGRect r) { return r.size.height; }
static inline CGFloat CGRectGetMidX(CGRect r) { return r.origin.x + r.size.width * 0.5; }
static inline CGFloat CGRectGetMidY(CGRect r) { return r.origin.y + r.size.height * 0.5; }
static const CGRect CGRectZero = {{0, 0}, {0, 0}};
static const CGPoint CGPointZero = {0, 0};
static const CGSize CGSizeZero = {0, 0};

typedef const struct CGColor *CGColorRef;
@interface UIColor (PreviewPalette)
@property(nonatomic, readonly) CGColorRef CGColor;
+ (instancetype)clearColor;
+ (instancetype)blackColor;
+ (instancetype)blueColor;
+ (instancetype)redColor;
+ (instancetype)greenColor;
+ (instancetype)yellowColor;
+ (instancetype)grayColor;
+ (instancetype)orangeColor;
+ (instancetype)purpleColor;
+ (instancetype)systemRedColor;
+ (instancetype)systemOrangeColor;
+ (instancetype)systemYellowColor;
+ (instancetype)systemGreenColor;
+ (instancetype)systemMintColor;
+ (instancetype)systemTealColor;
+ (instancetype)systemCyanColor;
+ (instancetype)systemBlueColor;
+ (instancetype)systemIndigoColor;
+ (instancetype)systemPurpleColor;
+ (instancetype)systemPinkColor;
+ (instancetype)systemGrayColor;
+ (instancetype)secondarySystemBackgroundColor;
+ (instancetype)tertiarySystemBackgroundColor;
+ (instancetype)separatorColor;
@end

@interface CALayer (PreviewStyle)
@property(nonatomic) CGFloat borderWidth;
@property(nonatomic) CGColorRef borderColor;
@property(nonatomic) BOOL masksToBounds;
@end

@interface UIView (PreviewLayout)
@property(nonatomic, strong) UIColor *tintColor;
@property(nonatomic, readonly) UIView *superview;
- (void)layoutSubviews;
- (void)setNeedsLayout;
- (void)layoutIfNeeded;
+ (void)animateWithDuration:(NSTimeInterval)duration animations:(void (^)(void))animations;
@end

@interface UILabel (PreviewText)
@property(nonatomic) NSInteger numberOfLines;
@end

@interface UISwitch : UIControl
@property(nonatomic, getter=isOn) BOOL on;
@property(nonatomic, strong) UIColor *onTintColor;
@property(nonatomic, strong) UIColor *thumbTintColor;
- (void)setOn:(BOOL)on animated:(BOOL)animated;
@end

@interface UISlider : UIControl
@property(nonatomic) float value;
@property(nonatomic) float minimumValue;
@property(nonatomic) float maximumValue;
@property(nonatomic, strong) UIColor *minimumTrackTintColor;
@property(nonatomic, strong) UIColor *maximumTrackTintColor;
@property(nonatomic, strong) UIColor *thumbTintColor;
- (void)setValue:(float)value animated:(BOOL)animated;
@end

@interface UISegmentedControl : UIControl
- (instancetype)initWithItems:(NSArray *)items;
@property(nonatomic) NSInteger selectedSegmentIndex;
@property(nonatomic, readonly) NSUInteger numberOfSegments;
@property(nonatomic, strong) UIColor *selectedSegmentTintColor;
- (void)setTitle:(NSString *)title forSegmentAtIndex:(NSUInteger)index;
- (NSString *)titleForSegmentAtIndex:(NSUInteger)index;
@end

enum { UIProgressViewStyleDefault = 0, UIProgressViewStyleBar = 1 };
@interface UIProgressView : UIView
- (instancetype)initWithProgressViewStyle:(NSInteger)style;
@property(nonatomic) float progress;
@property(nonatomic, strong) UIColor *progressTintColor;
@property(nonatomic, strong) UIColor *trackTintColor;
- (void)setProgress:(float)progress animated:(BOOL)animated;
@end

enum {
    UILayoutConstraintAxisHorizontal = 0, UILayoutConstraintAxisVertical = 1,
    UIStackViewDistributionFill = 0, UIStackViewDistributionFillEqually = 1,
    UIStackViewDistributionFillProportionally = 2, UIStackViewDistributionEqualSpacing = 3,
    UIStackViewAlignmentFill = 0, UIStackViewAlignmentLeading = 1,
    UIStackViewAlignmentCenter = 3, UIStackViewAlignmentTrailing = 4
};
@interface UIStackView : UIView
- (instancetype)initWithArrangedSubviews:(NSArray<UIView *> *)views;
- (void)addArrangedSubview:(UIView *)view;
- (void)removeArrangedSubview:(UIView *)view;
@property(nonatomic, readonly) NSArray<UIView *> *arrangedSubviews;
@property(nonatomic) NSInteger axis;
@property(nonatomic) NSInteger distribution;
@property(nonatomic) NSInteger alignment;
@property(nonatomic) CGFloat spacing;
@end

@interface UIScrollView : UIView
@property(nonatomic) CGSize contentSize;
@property(nonatomic) CGPoint contentOffset;
@property(nonatomic) UIEdgeInsets contentInset;
@property(nonatomic, getter=isScrollEnabled) BOOL scrollEnabled;
- (void)setContentOffset:(CGPoint)point animated:(BOOL)animated;
@end
