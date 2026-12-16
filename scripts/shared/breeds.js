// Fixed breed lists per animal type, used by the Add / Edit animal forms.
// "Mixed / Other" reveals a text box so unlisted breeds can still be entered.
(function () {
  const BREEDS = {
    Dog: ['Aspin (Asong Pinoy)', 'Beagle', 'Belgian Malinois', 'Bichon Frise', 'Border Collie', 'Boston Terrier',
      'Boxer', 'Bulldog (English)', 'Cavalier King Charles Spaniel', 'Chihuahua', 'Chow Chow', 'Cocker Spaniel',
      'Corgi (Pembroke Welsh)', 'Dachshund', 'Dalmatian', 'Doberman Pinscher', 'French Bulldog', 'German Shepherd',
      'Golden Retriever', 'Great Dane', 'Husky (Siberian)', 'Jack Russell Terrier', 'Japanese Spitz',
      'Labrador Retriever', 'Lhasa Apso', 'Maltese', 'Miniature Pinscher', 'Pekingese', 'Pomeranian', 'Poodle',
      'Pug', 'Rottweiler', 'Samoyed', 'Shar Pei', 'Shiba Inu', 'Shih Tzu', 'Yorkshire Terrier'],
    Cat: ['Puspin (Pusang Pinoy)', 'Abyssinian', 'American Shorthair', 'Bengal', 'British Shorthair', 'Burmese',
      'Exotic Shorthair', 'Himalayan', 'Maine Coon', 'Munchkin', 'Norwegian Forest Cat', 'Persian', 'Ragdoll',
      'Russian Blue', 'Scottish Fold', 'Siamese', 'Sphynx', 'Turkish Angora'],
    Bird: ['African Grey Parrot', 'Budgerigar (Budgie)', 'Canary', 'Cockatiel', 'Cockatoo', 'Conure', 'Finch',
      'Lovebird', 'Macaw', 'Pigeon', 'Zebra Finch'],
    Rabbit: ['Angora', 'Dutch', 'Flemish Giant', 'Holland Lop', 'Lionhead', 'Mini Lop', 'Mini Rex',
      'Netherland Dwarf', 'New Zealand White', 'Rex'],
    Mouse: ['Fancy Mouse', 'Hairless Mouse', 'Long-haired Mouse', 'Satin Mouse'],
    Hamster: ['Campbell\'s Dwarf', 'Chinese', 'Roborovski', 'Syrian (Golden)', 'Winter White Dwarf'],
    Fish: ['Arowana', 'Betta', 'Discus', 'Flowerhorn', 'Goldfish', 'Guppy', 'Koi', 'Molly', 'Oscar', 'Platy',
      'Tetra'],
    Turtle: ['Box Turtle', 'Map Turtle', 'Musk Turtle', 'Red-eared Slider', 'Softshell Turtle', 'Sulcata Tortoise',
      'Yellow-bellied Slider']
  };
  const OTHER = '__other__';

  function esc(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // Fill `select` with the breeds for `type`; preselect `current` (falls back to Other + text box).
  function fill(select, otherInput, type, current) {
    if (!select) return;
    const list = BREEDS[type] || [];
    current = (current || '').trim();
    let html;
    if (!type) {
      html = '<option value="">Select type first</option>';
    } else if (!list.length) {
      html = '<option value="">Select Breed *</option><option value="' + OTHER + '">Type the breed</option>';
    } else {
      html = '<option value="">Select Breed *</option>' +
        list.map(b => '<option value="' + esc(b) + '">' + esc(b) + '</option>').join('') +
        '<option value="' + OTHER + '">Mixed / Other (type it)</option>';
    }
    select.innerHTML = html;
    select.disabled = !type;
    let useOther = false;
    if (current && list.includes(current)) select.value = current;
    else if (current && type) { select.value = OTHER; useOther = true; }
    else if (type && !list.length) { select.value = OTHER; useOther = true; }
    if (otherInput) {
      otherInput.value = useOther ? current : '';
      otherInput.style.display = useOther ? '' : 'none';
    }
    select.onchange = function () {
      if (!otherInput) return;
      const show = select.value === OTHER;
      otherInput.style.display = show ? '' : 'none';
      if (show) otherInput.focus();
    };
  }

  function value(select, otherInput) {
    if (!select) return '';
    if (select.value === OTHER) return (otherInput?.value || '').trim();
    return select.value;
  }

  window.BLBreeds = { BREEDS, fill, value };
})();
