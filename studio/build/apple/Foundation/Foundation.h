#import <Declarations.h>

#define NO ((BOOL)0)
@interface NSString (PreviewEquality)
- (BOOL)isEqualToString:(NSString *)other;
@end

typedef double NSTimeInterval;
@interface NSDate : NSObject
+ (instancetype)date;
@property(readonly) NSTimeInterval timeIntervalSince1970;
@end

@interface NSTimeZone : NSObject
+ (instancetype)localTimeZone;
- (NSInteger)secondsFromGMTForDate:(NSDate *)date;
@end

enum {
    NSCalendarUnitYear = 4,
    NSCalendarUnitMonth = 8,
    NSCalendarUnitDay = 16,
    NSCalendarUnitWeekday = 512
};
@interface NSCalendar : NSObject
+ (instancetype)calendarWithIdentifier:(NSString *)identifier;
+ (instancetype)currentCalendar;
- (NSInteger)component:(NSUInteger)unit fromDate:(NSDate *)date;
- (NSDate *)dateByAddingUnit:(NSUInteger)unit value:(NSInteger)value toDate:(NSDate *)date options:(NSUInteger)options;
@end

extern void NSLog(NSString *format, ...) __attribute__((format(__NSString__, 1, 2)));

@interface NSObject (PreviewCreation)
+ (instancetype)new;
@end

@interface NSArray<__covariant ObjectType> : NSObject
+ (instancetype)arrayWithObjects:(const id [])objects count:(NSUInteger)count;
- (ObjectType)objectAtIndexedSubscript:(NSUInteger)index;
@property(readonly) ObjectType firstObject;
@property(readonly) ObjectType lastObject;
@property(readonly) NSUInteger count;
@end

@interface NSUserDefaults (PreviewValues)
- (id)objectForKey:(NSString *)key;
- (NSString *)stringForKey:(NSString *)key;
- (double)doubleForKey:(NSString *)key;
- (BOOL)boolForKey:(NSString *)key;
- (void)setObject:(id)value forKey:(NSString *)key;
- (void)setDouble:(double)value forKey:(NSString *)key;
- (void)setBool:(BOOL)value forKey:(NSString *)key;
- (void)removeObjectForKey:(NSString *)key;
@end
