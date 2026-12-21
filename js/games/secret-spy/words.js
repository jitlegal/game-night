/**
 * Secret Spy word bank. Family-friendly. Each category lists words that are easy to clue in one word
 * but close enough to each other that the spy's guess list is a real test. The spy's guess options
 * are drawn from the same category as the secret word.
 */
export const CATEGORIES = {
  'Places': ['beach', 'library', 'airport', 'hospital', 'zoo', 'castle', 'bakery', 'museum', 'campsite', 'farm', 'circus', 'submarine', 'bowling alley', 'ski resort', 'movie theater', 'space station'],
  'Animals': ['penguin', 'giraffe', 'octopus', 'kangaroo', 'owl', 'shark', 'elephant', 'hedgehog', 'flamingo', 'snail', 'panda', 'camel', 'bat', 'crocodile', 'peacock', 'sloth'],
  'Food': ['pizza', 'sushi', 'pancake', 'taco', 'popcorn', 'spaghetti', 'ice cream', 'burrito', 'cereal', 'soup', 'pretzel', 'cupcake', 'hot dog', 'salad', 'waffle', 'dumpling'],
  'Jobs': ['firefighter', 'chef', 'astronaut', 'dentist', 'pilot', 'farmer', 'magician', 'lifeguard', 'librarian', 'plumber', 'detective', 'teacher', 'mail carrier', 'zookeeper', 'barber', 'referee'],
  'Sports': ['soccer', 'tennis', 'surfing', 'bowling', 'golf', 'skiing', 'boxing', 'baseball', 'archery', 'gymnastics', 'swimming', 'hockey', 'volleyball', 'fencing', 'skateboarding', 'karate'],
  'Things at home': ['toaster', 'pillow', 'bathtub', 'umbrella', 'mirror', 'doorbell', 'blender', 'ladder', 'candle', 'vacuum', 'alarm clock', 'fridge', 'stairs', 'remote control', 'rug', 'washing machine'],
  'Vehicles': ['bicycle', 'helicopter', 'canoe', 'tractor', 'skateboard', 'hot air balloon', 'train', 'scooter', 'rocket', 'ambulance', 'sailboat', 'bus', 'motorcycle', 'limousine', 'tank', 'cable car'],
  'Weather & nature': ['rainbow', 'volcano', 'tornado', 'waterfall', 'snowflake', 'desert', 'thunder', 'glacier', 'jungle', 'island', 'cave', 'fog', 'earthquake', 'meadow', 'lightning', 'tide'],
  'Instruments': ['piano', 'drums', 'violin', 'trumpet', 'guitar', 'harp', 'flute', 'tambourine', 'accordion', 'xylophone', 'saxophone', 'bagpipes', 'banjo', 'triangle', 'cello', 'harmonica'],
  'Clothes': ['sock', 'scarf', 'tuxedo', 'raincoat', 'sneaker', 'crown', 'pajamas', 'mitten', 'swimsuit', 'apron', 'bow tie', 'cowboy hat', 'flip-flop', 'cape', 'tutu', 'backpack'],
  'Fantasy': ['dragon', 'wizard', 'unicorn', 'mermaid', 'ghost', 'robot', 'pirate', 'vampire', 'fairy', 'giant', 'ninja', 'alien', 'zombie', 'knight', 'genie', 'troll'],
  'Party stuff': ['balloon', 'cake', 'piñata', 'confetti', 'candles', 'presents', 'karaoke', 'costume', 'fireworks', 'party hat', 'disco ball', 'invitation', 'streamers', 'punch', 'magician', 'limbo'],
  'Holidays': ['Halloween', 'birthday', 'Thanksgiving', 'New Year', 'Valentine\'s Day', 'wedding', 'graduation', 'camping trip', 'snow day', 'road trip', 'sleepover', 'picnic', 'family reunion', 'first day of school', 'field trip', 'yard sale'],
  'Fruit & veg': ['banana', 'pineapple', 'carrot', 'watermelon', 'onion', 'coconut', 'broccoli', 'lemon', 'pumpkin', 'grape', 'potato', 'strawberry', 'corn', 'mushroom', 'avocado', 'cherry'],
  'Toys & games': ['yo-yo', 'kite', 'puzzle', 'teddy bear', 'chess', 'marbles', 'jump rope', 'frisbee', 'dominoes', 'water gun', 'rubber duck', 'trampoline', 'slinky', 'bubbles', 'hide and seek', 'tag'],
  'School': ['homework', 'recess', 'backpack', 'cafeteria', 'chalkboard', 'school bus', 'spelling test', 'locker', 'principal', 'crayon', 'science fair', 'gym class', 'library card', 'report card', 'field day', 'eraser'],
  'Body': ['elbow', 'eyebrow', 'knee', 'tongue', 'thumb', 'belly button', 'nose', 'ear', 'toe', 'shoulder', 'heart', 'hair', 'tooth', 'chin', 'ankle', 'skeleton'],
  'Kitchen': ['spatula', 'oven', 'whisk', 'microwave', 'cutting board', 'kettle', 'frying pan', 'rolling pin', 'teapot', 'lunchbox', 'cookie jar', 'dishwasher', 'fork', 'grater', 'colander', 'chopsticks'],
  'Ocean': ['whale', 'jellyfish', 'seaweed', 'lighthouse', 'coral', 'starfish', 'treasure chest', 'crab', 'dolphin', 'anchor', 'seashell', 'surfboard', 'shipwreck', 'seagull', 'sandcastle', 'pearl'],
  'Space': ['moon', 'astronaut', 'comet', 'telescope', 'black hole', 'Mars', 'satellite', 'sun', 'meteor', 'UFO', 'rocket', 'Saturn', 'galaxy', 'spacesuit', 'constellation', 'eclipse'],
  'Desserts': ['brownie', 'donut', 'milkshake', 'pie', 'cotton candy', 'cookie', 'popsicle', 'cheesecake', 'lollipop', 'pudding', 'marshmallow', 'jelly bean', 'churro', 's\'mores', 'gingerbread', 'sundae'],
  'Superpowers': ['flying', 'invisibility', 'super strength', 'teleporting', 'mind reading', 'time travel', 'shrinking', 'x-ray vision', 'super speed', 'shape shifting', 'talking to animals', 'breathing underwater', 'freezing time', 'laser eyes', 'stretching', 'healing'],
  'Bugs & critters': ['butterfly', 'spider', 'ladybug', 'ant', 'bee', 'worm', 'grasshopper', 'firefly', 'mosquito', 'caterpillar', 'dragonfly', 'beetle', 'cricket', 'snail', 'centipede', 'moth'],
  'Around town': ['playground', 'post office', 'gas station', 'car wash', 'pet shop', 'fire station', 'supermarket', 'laundromat', 'ice rink', 'water park', 'bus stop', 'barbershop', 'diner', 'toy store', 'parking lot', 'bridge'],
};
